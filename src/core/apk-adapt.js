// Android games, and standalone headset games above all, are not built with the Frame in mind. Three things
// in them can stop an otherwise fine game; this finds them and changes them in the installed copy.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseBinaryXml, startScreen } from './apk.js';
import { rewriteApk } from './apk-sign.js';
import { dataRoot } from './platform.js';
import { listZip, readZipEntry } from './zip.js';

const LOADER = 'lib/arm64-v8a/libopenxr_loader.so';
/** SteamVR's own copy of the standard OpenXR loader for Android. */
const standardLoader = () => process.env.ITCH_FRAME_XR_LOADER || '/opt/steamvr/bin/androidarm64/libopenxr_loader.so';
const CLIPBOARD = 'null cannot be cast to non-null type android.content.ClipboardManager';
const MAX_DEX = 16 * 1024 * 1024;

/** Finds an ASCII string in a dex file's sorted string table; -1 if absent. */
function dexString(dex, text) {
  const count = dex.readUInt32LE(56), ids = dex.readUInt32LE(60);
  const needle = Buffer.from(`${text}\0`);
  for (let hit = dex.indexOf(needle); hit >= 0; hit = dex.indexOf(needle, hit + 1)) {
    const start = hit - (text.length < 128 ? 1 : 2); // its length in characters comes first
    for (let i = 0; i < count; i++) if (dex.readUInt32LE(ids + i * 4) === start) return i;
  }
  return -1;
}
const dexStringAt = (dex, index) => {
  let at = dex.readUInt32LE(dex.readUInt32LE(60) + index * 4);
  while (dex[at++] & 0x80);
  return dex.toString('latin1', at, dex.indexOf(0, at));
};

/**
 * Godot 4.3 and 4.4 ask for Android's clipboard as they start and stop without it, and Lepton has none.
 * Takes out the check, so that they start with no clipboard. Returns null when there is nothing to change.
 */
export function withoutClipboardCheck(original) {
  if (original.toString('latin1', 0, 4) !== 'dex\n' || original.readUInt32LE(40) !== 0x12345678) return null;
  const message = dexString(original, CLIPBOARD);
  if (message < 0) return null;
  const dex = Buffer.from(original), methods = dex.readUInt32LE(92);
  const code = dex.readUInt32LE(108), codeEnd = code + dex.readUInt32LE(104);
  let changed = false;
  for (let p = code + (code & 1); p + 12 <= codeEnd; p += 2) {
    // const-string vX, message; invoke-static {vY, vX}, checkNotNull
    const jumbo = dex[p] === 0x1b;
    if (!(jumbo ? dex.readUInt32LE(p + 2) === message : dex[p] === 0x1a && dex.readUInt16LE(p + 2) === message)) continue;
    const call = p + (jumbo ? 6 : 4);
    if (dex.readUInt16LE(call) !== 0x2071 || dexStringAt(dex, dex.readUInt32LE(methods + dex.readUInt16LE(call + 2) * 8 + 4)) !== 'checkNotNull') continue;
    dex.fill(0, call, call + 6);
    changed = true;
  }
  if (!changed) return null;
  createHash('sha1').update(dex.subarray(32)).digest().copy(dex, 12);
  let a = 1, b = 0; // Adler-32
  for (let i = 12; i < dex.length;) {
    for (const stop = Math.min(i + 3800, dex.length); i < stop; i++) { a += dex[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  dex.writeUInt32LE(((b << 16) | a) >>> 0, 8);
  return dex;
}

const ATTR_NAME = 0x01010003, NONE = 0xffffffff;

/**
 * Marks the app's first screen as the launcher's, see startScreen. Returns null when it already is.
 * Adds an intent filter to it: MAIN and LAUNCHER, as Lepton looks for them.
 */
export function withStartScreen(xml) {
  const start = startScreen(parseBinaryXml(xml));
  if (!start || start.ready) return null;
  const pool = xml.readUInt16LE(2), poolSize = xml.readUInt32LE(pool + 4), count = xml.readUInt32LE(pool + 8);
  if (xml.readUInt16LE(pool) !== 0x0001 || xml.readUInt32LE(pool + 12)) throw new Error('unusual manifest');
  const utf8 = (xml.readUInt32LE(pool + 16) & 0x100) !== 0, offsets = pool + xml.readUInt16LE(pool + 2), data = pool + xml.readUInt32LE(pool + 20);

  const map = pool + poolSize; // resource ids of the first strings; the one for android:name gives its string
  if (xml.readUInt16LE(map) !== 0x0180) throw new Error('unusual manifest');
  let name = -1;
  for (let i = 0, at = map + 8; at < map + xml.readUInt32LE(map + 4); i++, at += 4) if (xml.readUInt32LE(at) === ATTR_NAME) name = i;
  let namespace = NONE;
  for (let p = map; p < xml.length; p += xml.readUInt32LE(p + 4)) if (xml.readUInt16LE(p) === 0x0100) { namespace = xml.readUInt32LE(p + 20); break; }
  if (name < 0 || namespace === NONE) throw new Error('unusual manifest');

  // Strings are added at the end, so every index already in use stays right.
  const added = ['intent-filter', 'action', 'category', 'android.intent.action.MAIN', 'android.intent.category.LAUNCHER'];
  const texts = added.map(t => utf8 ? Buffer.from(`${String.fromCharCode(t.length, t.length)}${t}\0`, 'latin1')
    : Buffer.concat([Buffer.from([t.length, 0]), Buffer.from(`${t}\0`, 'utf16le')]));
  let at = map - data;
  const table = Buffer.alloc(added.length * 4);
  texts.forEach((t, i) => { table.writeUInt32LE(at, i * 4); at += t.length; });
  const body = Buffer.concat([xml.subarray(data, map), ...texts]), padding = Buffer.alloc(-body.length & 3);
  const header = Buffer.from(xml.subarray(pool, offsets));
  const newPool = Buffer.concat([header, xml.subarray(offsets, offsets + count * 4), table, body, padding]);
  newPool.writeUInt32LE(newPool.length, 4);
  newPool.writeUInt32LE(count + added.length, 8);
  newPool.writeUInt32LE(newPool.readUInt32LE(16) & ~1, 16); // no longer sorted
  newPool.writeUInt32LE(header.length + (count + added.length) * 4, 20);

  const words = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };
  const [FILTER, ACTION, CATEGORY, MAIN, LAUNCHER] = added.map((_, i) => count + i);
  const open = (tag, value) => words(0x00100102, value === undefined ? 36 : 56, 1, NONE, NONE, tag, 0x00140014, value === undefined ? 0 : 1, 0,
    ...(value === undefined ? [] : [namespace, name, value, 0x03000008, value]));
  const close = tag => words(0x00100103, 24, 1, NONE, NONE, tag);
  const filter = Buffer.concat([open(FILTER), open(ACTION, MAIN), close(ACTION), open(CATEGORY, LAUNCHER), close(CATEGORY), close(FILTER)]);
  const result = Buffer.concat([xml.subarray(0, pool), newPool, xml.subarray(map, start.activity.end), filter, xml.subarray(start.activity.end)]);
  result.writeUInt32LE(result.length, 4);
  return result;
}

/**
 * Changes an APK so that it can start on the Frame, if it needs that.
 * @param {string} file the installed copy
 * @returns {string[]} what was changed, in words; empty when the APK was left as it was
 */
export function adaptApk(file) {
  const entries = listZip(file), changes = new Map(), done = [];
  const manifest = withStartScreen(readZipEntry(file, entries.find(e => e.name === 'AndroidManifest.xml')));
  if (manifest) {
    changes.set('AndroidManifest.xml', manifest);
    done.push('has a start screen the Frame finds');
  }
  const loader = entries.find(e => e.name === LOADER);
  // Meta's loader knows only Meta's headsets. The standard one has the same functions and finds SteamVR.
  if (loader && fs.existsSync(standardLoader()) && readZipEntry(file, loader).includes('com.oculus.systemdriver')) {
    changes.set(LOADER, fs.readFileSync(standardLoader()));
    done.push('uses SteamVR instead of Meta’s VR system');
  }
  for (const entry of entries.filter(e => /^classes\d*\.dex$/.test(e.name) && e.size <= MAX_DEX)) {
    const dex = withoutClipboardCheck(readZipEntry(file, entry));
    if (!dex) continue;
    changes.set(entry.name, dex);
    done.push('starts without a clipboard');
  }
  if (changes.size) rewriteApk(file, changes, path.join(dataRoot, 'apk-signing.json'));
  return done;
}
