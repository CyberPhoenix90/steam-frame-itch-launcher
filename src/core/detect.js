// Works out what a downloaded file or folder is from its contents, never from
// its name: itch upload names are free text.
import fs from 'node:fs';
import path from 'node:path';
import { listZip } from './zip.js';
import { inspectApk } from './apk.js';

/** Platforms the launcher knows how to run. */
export const KINDS = ['web', 'android', 'windows', 'linux-x64', 'linux-arm64'];

const HELPER = /(crash|unins|setup|redist|prereq|dxweb|cleanup|report|updater?\b|chrome[-_]sandbox|chrome_crashpad|notification_helper|createdump|elevate|7za)/i;
const HELPER_DIR = /(^|\/)(_?commonredist|redist|directx|engine|monobleedingedge|jre|jdk|runtime|locales|__macosx)(\/|$)/i;
const VR_FILE = /(^|[/\\])(lib)?(openxr_loader|openvr_api|ovrplugin|ovrplugin_openxr|unityopenxr|xrsdkopenvr)([-_.][^/\\]*)?\.(dll|so)$/i;
const MAX_FILES = 200_000;

/** Reads a file's header. Returns null for anything that cannot be started. */
export function identify(file) {
  let head;
  const fd = fs.openSync(file, 'r');
  try {
    head = Buffer.alloc(4096);
    head = head.subarray(0, fs.readSync(fd, head, 0, 4096, 0));
    if (head.length >= 64 && head.readUInt32BE(0) === 0x7f454c46) return identifyElf(fd, head);
    if (head.length >= 64 && head.toString('latin1', 0, 2) === 'MZ') return identifyPe(fd, head);
  } finally { fs.closeSync(fd); }
  if (head.length > 2 && head.toString('latin1', 0, 2) === '#!') return { format: 'script' };
  return null;
}

function identifyElf(fd, head) {
  if (head[4] !== 2 || head[5] !== 1) return { format: 'elf', arch: 'other', executable: true };
  const type = head.readUInt16LE(16), machine = head.readUInt16LE(18);
  const arch = { 0x3e: 'x64', 0xb7: 'arm64' }[machine] ?? 'other';
  const offset = Number(head.readBigUInt64LE(32)), each = head.readUInt16LE(54), count = head.readUInt16LE(56);
  const table = Buffer.alloc(Math.min(each * count, 65536));
  fs.readSync(fd, table, 0, table.length, offset);
  let interpreter = false;
  for (let i = 0; i * each + 4 <= table.length && each; i++) if (table.readUInt32LE(i * each) === 3) interpreter = true;
  // ET_EXEC, or a position-independent executable (ET_DYN with an interpreter); libraries have none.
  return { format: 'elf', arch, executable: type === 2 || (type === 3 && interpreter) };
}

function identifyPe(fd, head) {
  const at = head.readUInt32LE(60), pe = Buffer.alloc(24);
  if (fs.readSync(fd, pe, 0, 24, at) < 24 || pe.readUInt32LE(0) !== 0x00004550) return null;
  const arch = { 0x8664: 'x64', 0x14c: 'x86', 0xaa64: 'arm64' }[pe.readUInt16LE(4)] ?? 'other';
  return { format: 'pe', arch, executable: (pe.readUInt16LE(22) & 0x2000) === 0 };
}

/** What a single downloaded file is: an app, a game archive, or a bare program. */
export function classifyFile(file) {
  const fd = fs.openSync(file, 'r');
  let head = Buffer.alloc(512);
  try { head = head.subarray(0, fs.readSync(fd, head, 0, 512, 0)); } finally { fs.closeSync(fd); }
  const magic = head.toString('latin1', 0, 8);
  if (magic.startsWith('PK')) {
    const names = new Set(listZip(file).map(e => e.name));
    return names.has('AndroidManifest.xml') ? 'apk' : 'archive';
  }
  if (magic.startsWith('\x1f\x8b') || magic.startsWith('BZh') || magic.startsWith('\xfd7zXZ') || magic.startsWith('\x28\xb5\x2f\xfd')
    || magic.startsWith('7z\xbc\xaf\x27\x1c') || magic.startsWith('Rar!') || head.toString('latin1', 257, 262) === 'ustar') return 'archive';
  const program = identify(file);
  if (program?.executable) return 'program';
  if (/^\s*(<!doctype html|<html)/i.test(head.toString('utf8'))) return 'html';
  return 'unknown';
}

/** Every regular file below root, as paths relative to it. Symlinks are not followed. */
export function walk(root) {
  const files = [], pending = [''];
  while (pending.length) {
    const dir = pending.pop();
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) pending.push(relative);
      else if (entry.isFile()) files.push(relative);
      if (files.length > MAX_FILES) throw new Error('too many files');
    }
  }
  return files.sort();
}

function kindOf(program) {
  if (program.format === 'pe') return program.arch === 'x64' || program.arch === 'x86' || program.arch === 'arm64' ? 'windows' : null;
  if (program.format === 'elf') return program.arch === 'other' ? null : `linux-${program.arch}`;
  return null;
}

/**
 * Finds what can be started in an unpacked game, best first.
 * @param {string} root @param {string[]} order preferred kinds, most wanted first
 */
export function findTargets(root, order = ['linux-arm64', 'windows', 'linux-x64', 'web', 'android']) {
  const files = walk(root), vr = files.some(f => VR_FILE.test(f)), targets = [];
  const depth = f => f.split('/').length;
  for (const file of files) {
    const full = path.join(root, file), name = path.basename(file), size = fs.statSync(full).size;
    if (/\.apk$/i.test(file) && classifyFile(full) === 'apk') {
      targets.push({ kind: 'android', path: file, size, vr: inspectApk(full).vr });
      continue;
    }
    if (/^index\.html?$/i.test(name)) { targets.push({ kind: 'web', path: file, size, vr: false }); continue; }
    if (/\.(dll|so(\.\d+)*|png|jpe?g|ogg|wav|mp3|pck|json|txt|js|css)$/i.test(name)) continue;
    const program = identify(full);
    if (!program?.executable) continue;
    const kind = kindOf(program);
    if (kind) targets.push({ kind, path: file, size, vr });
  }
  // An Electron or NW.js game ships html inside it; a native program at the same level or above wins.
  const rank = t => [
    HELPER.test(path.basename(t.path)) || HELPER_DIR.test(t.path) ? 1 : 0,
    t.kind === 'web' && targets.some(o => o.kind !== 'web' && depth(o.path) <= depth(t.path)) ? 1 : 0,
    order.indexOf(t.kind) < 0 ? order.length : order.indexOf(t.kind),
    depth(t.path),
    -t.size,
  ];
  return targets.map(t => ({ t, r: rank(t) })).sort((a, b) => {
    for (let i = 0; i < a.r.length; i++) if (a.r[i] !== b.r[i]) return a.r[i] - b.r[i];
    return a.t.path < b.t.path ? -1 : 1;
  }).map(x => x.t);
}
