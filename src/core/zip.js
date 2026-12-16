// Minimal read-only zip access (central directory + stored/deflated entries),
// enough to look inside an APK without unpacking it.
import fs from 'node:fs';
import zlib from 'node:zlib';

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;
const MAX_DIRECTORY = 64 * 1024 * 1024, MAX_ENTRY = 16 * 1024 * 1024;

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, position));
}

/** @returns {{name:string, method:number, compressed:number, size:number, offset:number}[]} */
export function listZip(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const tailLength = Math.min(size, 65557);
    const tail = readAt(fd, size - tailLength, tailLength);
    let at = tail.length - 22;
    while (at >= 0 && tail.readUInt32LE(at) !== EOCD) at--;
    if (at < 0) throw new Error('not a zip file');
    const directorySize = tail.readUInt32LE(at + 12), directoryOffset = tail.readUInt32LE(at + 16);
    if (directorySize > MAX_DIRECTORY || directoryOffset + directorySize > size) throw new Error('unsupported zip file');
    const directory = readAt(fd, directoryOffset, directorySize);
    const entries = [];
    for (let p = 0; p + 46 <= directory.length && directory.readUInt32LE(p) === CENTRAL;) {
      const nameLength = directory.readUInt16LE(p + 28);
      entries.push({
        name: directory.toString('utf8', p + 46, p + 46 + nameLength),
        method: directory.readUInt16LE(p + 10),
        compressed: directory.readUInt32LE(p + 20),
        size: directory.readUInt32LE(p + 24),
        offset: directory.readUInt32LE(p + 42),
      });
      p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32);
    }
    return entries;
  } finally { fs.closeSync(fd); }
}

export function readZipEntry(file, entry) {
  if (entry.size > MAX_ENTRY || entry.compressed > MAX_ENTRY) throw new Error(`${entry.name} is too large`);
  const fd = fs.openSync(file, 'r');
  try {
    const header = readAt(fd, entry.offset, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== LOCAL) throw new Error('damaged zip file');
    const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const data = readAt(fd, start, entry.compressed);
    if (entry.method === 0) return data;
    if (entry.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY });
    throw new Error(`${entry.name}: unsupported compression`);
  } finally { fs.closeSync(fd); }
}
