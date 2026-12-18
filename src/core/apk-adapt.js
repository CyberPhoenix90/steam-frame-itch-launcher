// Android games, and standalone headset games above all, are not built with the Frame in mind. A few things
// in them can stop or spoil an otherwise fine game; this finds them and changes them in the installed copy.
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

const ATTR_NAME = 0x01010003, ATTR_RESIZEABLE = 0x010104f6, NONE = 0xffffffff;
const words = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };

/** The parts of a manifest that the changes below need: its strings, the table of resource ids for the first of them, and the rest. */
function openManifest(xml) {
  const pool = xml.readUInt16LE(2), map = pool + xml.readUInt32LE(pool + 4); // the id of android:name gives its string
  if (xml.readUInt16LE(pool) !== 0x0001 || xml.readUInt32LE(pool + 12) || xml.readUInt16LE(map) !== 0x0180) throw new Error('unusual manifest');
  const ids = [];
  for (let at = map + 8; at < map + xml.readUInt32LE(map + 4); at += 4) ids.push(xml.readUInt32LE(at));
  let namespace = NONE;
  for (let p = map; p < xml.length; p += xml.readUInt32LE(p + 4)) if (xml.readUInt16LE(p) === 0x0100) { namespace = xml.readUInt32LE(p + 20); break; }
  if (namespace === NONE) throw new Error('unusual manifest');
  return { pool, map, ids, namespace, count: xml.readUInt32LE(pool + 8), body: map + xml.readUInt32LE(map + 4) };
}

/** The start of a manifest up to its first element, with strings added at the end, so every index already in use stays right. */
function headWith(xml, { pool, map, ids, count }, added, moreIds = []) {
  const utf8 = (xml.readUInt32LE(pool + 16) & 0x100) !== 0, offsets = pool + xml.readUInt16LE(pool + 2), data = pool + xml.readUInt32LE(pool + 20);
  const texts = added.map(t => utf8 ? Buffer.from(`${String.fromCharCode(t.length, t.length)}${t}\0`, 'latin1')
    : Buffer.concat([Buffer.from([t.length, 0]), Buffer.from(`${t}\0`, 'utf16le')]));
  let at = map - data;
  const table = words(...texts.map(t => { const start = at; at += t.length; return start; }));
  const strings = Buffer.concat([xml.subarray(data, map), ...texts]), padding = Buffer.alloc(-strings.length & 3);
  const header = Buffer.from(xml.subarray(pool, offsets));
  const newPool = Buffer.concat([header, xml.subarray(offsets, offsets + count * 4), table, strings, padding]);
  newPool.writeUInt32LE(newPool.length, 4);
  newPool.writeUInt32LE(count + added.length, 8);
  newPool.writeUInt32LE(newPool.readUInt32LE(16) & ~1, 16); // no longer sorted
  newPool.writeUInt32LE(header.length + (count + added.length) * 4, 20);
  const all = [...ids, ...moreIds];
  return Buffer.concat([xml.subarray(0, pool), newPool, words(0x00080180, 8 + all.length * 4, ...all)]);
}

const manifestOf = parts => { const xml = Buffer.concat(parts); xml.writeUInt32LE(xml.length, 4); return xml; };

/**
 * Marks the app's first screen as the launcher's, see startScreen. Returns null when it already is.
 * Adds an intent filter to it: MAIN and LAUNCHER, as Lepton looks for them.
 */
export function withStartScreen(xml) {
  const start = startScreen(parseBinaryXml(xml));
  if (!start || start.ready) return null;
  const manifest = openManifest(xml), { count, namespace, body } = manifest, name = manifest.ids.indexOf(ATTR_NAME);
  if (name < 0) throw new Error('unusual manifest');
  const added = ['intent-filter', 'action', 'category', 'android.intent.action.MAIN', 'android.intent.category.LAUNCHER'];
  const [FILTER, ACTION, CATEGORY, MAIN, LAUNCHER] = added.map((_, i) => count + i);
  const open = (tag, value) => words(0x00100102, value === undefined ? 36 : 56, 1, NONE, NONE, tag, 0x00140014, value === undefined ? 0 : 1, 0,
    ...(value === undefined ? [] : [namespace, name, value, 0x03000008, value]));
  const close = tag => words(0x00100103, 24, 1, NONE, NONE, tag);
  const filter = Buffer.concat([open(FILTER), open(ACTION, MAIN), close(ACTION), open(CATEGORY, LAUNCHER), close(CATEGORY), close(FILTER)]);
  return manifestOf([headWith(xml, manifest, added), xml.subarray(body, start.activity.end), filter, xml.subarray(start.activity.end)]);
}

/**
 * Says that the app cannot be resized. Lepton opens every other app in a window with a title bar, on top of
 * Android's home screen; only these get the whole screen. Returns null when the manifest says so already.
 */
export function withFullScreen(xml) {
  const manifest = openManifest(xml), { count, namespace, body } = manifest, known = manifest.ids.indexOf(ATTR_RESIZEABLE);
  const name = known < 0 ? count : known, idOf = index => index === name ? ATTR_RESIZEABLE : manifest.ids[index] ?? 0;
  const tags = parseBinaryXml(xml).map(e => e.name), parts = [];
  let changed = false, copied = body, element = 0;
  for (let p = body; p + 8 <= xml.length; p += xml.readUInt32LE(p + 4)) {
    if (xml.readUInt16LE(p) !== 0x0102) continue;
    const tag = tags[element++];
    if (tag !== 'application' && tag !== 'activity') continue;
    const size = xml.readUInt32LE(p + 4), first = p + 16 + xml.readUInt16LE(p + 24), length = xml.readUInt16LE(p + 28);
    const attributes = Array.from({ length }, (_, i) => first + i * 20), id = at => idOf(xml.readUInt32LE(at + 4));
    const own = attributes.find(at => id(at) === ATTR_RESIZEABLE);
    const no = words(namespace, name, NONE, 0x12000008, 0); // android:resizeableActivity="false"
    if (own === undefined ? tag === 'activity' : xml.readUInt32LE(own + 16) === 0) continue; // an activity takes the app's word
    changed = true;
    if (own !== undefined) { parts.push(xml.subarray(copied, own), no); copied = own + 20; continue; }
    const before = attributes.findIndex(at => id(at) > ATTR_RESIZEABLE), place = before < 0 ? length : before; // Android wants them in order
    const start = Buffer.from(xml.subarray(p, first));
    start.writeUInt32LE(size + 20, 4);
    start.writeUInt16LE(length + 1, 28);
    for (const at of [30, 32, 34]) if (start.readUInt16LE(at) > place) start.writeUInt16LE(start.readUInt16LE(at) + 1, at); // where id, class and style are
    parts.push(xml.subarray(copied, p), start, xml.subarray(first, first + place * 20), no);
    copied = first + place * 20;
  }
  if (!changed) return null;
  const head = known < 0 ? headWith(xml, manifest, ['resizeableActivity'], [...Array(count - manifest.ids.length).fill(0), ATTR_RESIZEABLE]) : xml.subarray(0, body);
  return manifestOf([head, ...parts, xml.subarray(copied)]);
}

/**
 * Changes an APK so that it can start on the Frame, if it needs that.
 * @param {string} file the installed copy
 * @param {{flat?:boolean}} [options] flat: it plays on a screen, not in VR
 * @returns {string[]} what was changed, in words; empty when the APK was left as it was
 */
export function adaptApk(file, { flat = false } = {}) {
  const entries = listZip(file), changes = new Map(), done = [];
  let manifest = readZipEntry(file, entries.find(e => e.name === 'AndroidManifest.xml'));
  for (const [change, what] of [[withStartScreen, 'has a start screen the Frame finds'], ...(flat ? [[withFullScreen, 'fills the screen']] : [])]) {
    const changed = change(manifest);
    if (!changed) continue;
    changes.set('AndroidManifest.xml', manifest = changed);
    done.push(what);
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
