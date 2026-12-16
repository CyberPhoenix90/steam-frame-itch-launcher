// Reads the few facts we need from an APK: package, minimum Android version,
// native ABIs, and whether it is an immersive (VR) app.
import path from 'node:path';
import { listZip, readZipEntry } from './zip.js';

const VR_CATEGORIES = [
  'com.oculus.intent.category.VR',
  'org.khronos.openxr.intent.category.IMMERSIVE_HMD',
];
// Older Quest games carry these instead of a VR category.
const VR_META = ['com.samsung.android.vr.application.mode', 'com.oculus.supportedDevices', 'com.oculus.vr.focusaware'];
const ATTR_MIN_SDK = 0x0101020c;
/** Lepton is Android 11. */
export const LEPTON_API = 30;

/** Parses Android binary XML into a flat list of elements; `parent` is another element or null, `end` where its end tag begins. */
export function parseBinaryXml(b) {
  if (b.readUInt16LE(0) !== 0x0003) throw new Error('AndroidManifest.xml is not binary XML');
  let strings = [], resourceIds = [];
  const elements = [], open = [];
  for (let p = b.readUInt16LE(2); p + 8 <= b.length;) {
    const type = b.readUInt16LE(p), headerSize = b.readUInt16LE(p + 2), size = b.readUInt32LE(p + 4);
    if (size < 8 || p + size > b.length) break;
    if (type === 0x0001) strings = parseStrings(b, p, headerSize);
    else if (type === 0x0180) {
      for (let q = p + headerSize; q + 4 <= p + size; q += 4) resourceIds.push(b.readUInt32LE(q));
    } else if (type === 0x0102) {
      const body = p + headerSize, attributes = {};
      const start = body + b.readUInt16LE(body + 8), each = b.readUInt16LE(body + 10), count = b.readUInt16LE(body + 12);
      for (let i = 0; i < count; i++) {
        const a = start + i * each;
        const nameIndex = b.readUInt32LE(a + 4), raw = b.readUInt32LE(a + 8);
        const valueType = b[a + 15], value = b.readUInt32LE(a + 16);
        // Names may be stripped by optimisers; the resource id is authoritative.
        const key = resourceIds[nameIndex] === ATTR_MIN_SDK ? 'minSdkVersion' : strings[nameIndex];
        attributes[key] = raw !== 0xffffffff ? strings[raw] : valueType === 0x03 ? strings[value] : value;
      }
      const element = { name: strings[b.readUInt32LE(body + 4)], attributes, parent: open.at(-1) ?? null, end: 0 };
      elements.push(element);
      open.push(element);
    } else if (type === 0x0103) { const closed = open.pop(); if (closed) closed.end = p; }
    p += size;
  }
  return elements;
}

function parseStrings(b, p, headerSize) {
  const count = b.readUInt32LE(p + 8), utf8 = (b.readUInt32LE(p + 16) & 0x100) !== 0;
  const data = p + b.readUInt32LE(p + 20), out = [];
  for (let i = 0; i < count; i++) {
    let q = data + b.readUInt32LE(p + headerSize + i * 4);
    if (utf8) {
      q += b[q] & 0x80 ? 2 : 1; // length in characters
      let length = b[q++];
      if (length & 0x80) length = ((length & 0x7f) << 8) | b[q++];
      out.push(b.toString('utf8', q, q + length));
    } else {
      let length = b.readUInt16LE(q); q += 2;
      if (length & 0x8000) { length = ((length & 0x7fff) << 16) | b.readUInt16LE(q); q += 2; }
      out.push(b.toString('utf16le', q, q + length * 2));
    }
  }
  return out;
}

const MAIN = 'android.intent.action.MAIN', LAUNCHER = 'android.intent.category.LAUNCHER';

/**
 * The screen an app starts with. Lepton finds it only when the activity itself is marked as the launcher's;
 * builds for Meta's store mark it INFO, and Godot 4.7 marks an alias of it.
 * @returns {{activity:object, ready:boolean}|null}
 */
export function startScreen(elements) {
  const within = (element, name) => { for (let e = element.parent; e; e = e.parent) if (e.name === name) return e; return null; };
  const marked = (kind, value) => elements.filter(e => e.name === kind && e.attributes.name === value);
  const launcher = marked('category', LAUNCHER).filter(c => marked('action', MAIN).some(a => a.parent === c.parent));
  const ready = launcher.map(c => within(c, 'activity')).find(Boolean);
  if (ready) return { activity: ready, ready: true };
  const activities = elements.filter(e => e.name === 'activity');
  const aliased = launcher.map(c => within(c, 'activity-alias')?.attributes.targetActivity).map(name => activities.find(a => a.attributes.name === name)).find(Boolean);
  const main = marked('action', MAIN).map(a => within(a, 'activity')).filter(Boolean);
  const activity = aliased ?? main.find(a => elements.some(e => VR_CATEGORIES.includes(String(e.attributes.name)) && within(e, 'activity') === a)) ?? main[0];
  return activity ? { activity, ready: false } : null;
}

export function inspectApk(file) {
  const entries = listZip(file);
  const manifest = entries.find(e => e.name === 'AndroidManifest.xml');
  if (!manifest) throw new Error('not an Android app');
  const elements = parseBinaryXml(readZipEntry(file, manifest));
  const root = elements.find(e => e.name === 'manifest');
  const minSdk = Number(elements.find(e => e.name === 'uses-sdk')?.attributes.minSdkVersion ?? 1);
  const abis = [...new Set(entries.map(e => /^lib\/([^/]+)\/[^/]+\.so$/.exec(e.name)?.[1]).filter(Boolean))];
  const has = library => entries.some(e => /^lib\/arm64-v8a\//.test(e.name) && path.basename(e.name) === library);
  const openxr = has('libopenxr_loader.so'), vrapi = has('libvrapi.so');
  const vr = openxr || vrapi || elements.some(e => (e.name === 'category' && VR_CATEGORIES.includes(String(e.attributes.name)))
    || (e.name === 'meta-data' && VR_META.includes(String(e.attributes.name)))
    || (e.name === 'uses-feature' && e.attributes.name === 'android.hardware.vr.headtracking'));
  // SteamVR gives Android apps OpenXR only. Not a refusal: some engines carry both and choose at run time.
  const warning = vrapi && !openxr ? 'It was made for the old Oculus VrApi, which the Frame does not have, so it will probably not start. A newer version built with OpenXR would.' : null;
  const problems = [];
  if (!startScreen(elements)) problems.push('has no screen to start with');
  if (minSdk > LEPTON_API) problems.push(`needs Android API ${minSdk}; the Frame's Android runtime has ${LEPTON_API}`);
  if (abis.length && !abis.includes('arm64-v8a')) problems.push(`has no arm64 build (only ${abis.join(', ')})`);
  return { package: String(root?.attributes.package ?? ''), minSdk, abis, vr, warning, problems };
}
