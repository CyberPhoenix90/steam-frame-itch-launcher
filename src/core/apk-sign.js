// Writes a changed copy of an APK: some entries replaced, then signed again (APK Signature Scheme v2)
// with a key made on this machine. Android refuses an APK whose signature does not match its contents.
import { createHash, generateKeyPairSync, randomBytes, sign as signData, createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CHUNK = 1024 * 1024, PAGE = 16384;
const BLOCK_MAGIC = 'APK Sig Block 42', V2_ID = 0x7109871a, ECDSA_SHA256 = 0x0201;

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
/** A length-prefixed run of parts, the one structure APK signatures are made of. */
const lp = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length), body]); };

function readAt(fd, position, length) {
  const b = Buffer.alloc(length);
  if (fs.readSync(fd, b, 0, length, position) !== length) throw new Error('damaged APK');
  return b;
}

// --- the key ------------------------------------------------------------------

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};

/** The smallest certificate Android takes: self-signed, for the key it holds. */
function certificate(privateKey, publicKey) {
  const ecdsaSha256 = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
  const name = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('itch-frame local repair')))));
  const serial = randomBytes(8); serial[0] = (serial[0] & 0x7f) | 1;
  const body = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ecdsaSha256, name,
    der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z'))), name, publicKey.export({ type: 'spki', format: 'der' }));
  return der(0x30, body, ecdsaSha256, der(0x03, Buffer.from([0]), signData('sha256', body, privateKey)));
}

/** This machine's key, made on first use. Kept, so that a repaired update can replace a repaired game. */
function localKey(file) {
  if (!fs.existsSync(file)) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({ key: privateKey.export({ type: 'pkcs8', format: 'pem' }), certificate: certificate(privateKey, publicKey).toString('base64') });
    fs.writeFileSync(file + '.tmp', text, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  const { key, certificate: cert } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const privateKey = createPrivateKey(key);
  return { privateKey, publicKey: createPublicKey(privateKey), certificate: Buffer.from(cert, 'base64') };
}

// --- the file -----------------------------------------------------------------

/** SHA-256 over 1 MiB pieces of the three signed sections, as the scheme defines it. */
function contentDigest(fd, entriesEnd, directory, end) {
  const digests = [];
  const add = chunk => digests.push(createHash('sha256').update(Buffer.from([0xa5])).update(u32(chunk.length)).update(chunk).digest());
  for (let at = 0; at < entriesEnd; at += CHUNK) add(readAt(fd, at, Math.min(CHUNK, entriesEnd - at)));
  for (const section of [directory, end]) for (let at = 0; at < section.length; at += CHUNK) add(section.subarray(at, at + CHUNK));
  return createHash('sha256').update(Buffer.from([0x5a])).update(u32(digests.length)).update(Buffer.concat(digests)).digest();
}

function signingBlock(digest, { privateKey, publicKey, certificate: cert }) {
  const signed = Buffer.concat([lp(lp(u32(ECDSA_SHA256), lp(digest))), lp(lp(cert)), lp()]);
  const signer = lp(lp(signed), lp(lp(u32(ECDSA_SHA256), lp(signData('sha256', signed, privateKey)))), lp(publicKey.export({ type: 'spki', format: 'der' })));
  const value = lp(signer);
  const pair = Buffer.concat([u64(value.length + 4), u32(V2_ID), value]);
  const size = u64(pair.length + 24);
  return Buffer.concat([size, pair, size, Buffer.from(BLOCK_MAGIC)]);
}

/**
 * Replaces entries of an APK in place and signs it. Everything else keeps its bytes and its alignment.
 * @param {string} file @param {Map<string, Buffer>} changes new contents by entry name @param {string} keyFile
 */
export function rewriteApk(file, changes, keyFile) {
  const work = `${file}.rewriting`;
  fs.copyFileSync(file, work);
  const fd = fs.openSync(work, 'r+');
  try {
    const { size } = fs.fstatSync(fd);
    const tailLength = Math.min(size, 65557), tail = readAt(fd, size - tailLength, tailLength), at = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
    if (at < 0) throw new Error('damaged APK');
    const end = Buffer.from(tail.subarray(at, at + 22));
    end.writeUInt16LE(0, 20); // no comment
    const directorySize = end.readUInt32LE(12), directoryOffset = end.readUInt32LE(16);
    if (directoryOffset === 0xffffffff) throw new Error('APKs over 4 GB are not supported');
    const directory = readAt(fd, directoryOffset, directorySize);
    let write = directoryOffset;
    if (directoryOffset >= 32) {
      const footer = readAt(fd, directoryOffset - 24, 24);
      if (footer.toString('latin1', 8) === BLOCK_MAGIC) write = directoryOffset - Number(footer.readBigUInt64LE(0)) - 8;
    }
    fs.ftruncateSync(fd, write);

    const records = [], pending = new Map(changes);
    for (let p = 0; p + 46 <= directory.length && directory.readUInt32LE(p) === 0x02014b50;) {
      const nameLength = directory.readUInt16LE(p + 28), next = p + 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32);
      const nameBytes = directory.subarray(p + 46, p + 46 + nameLength), name = nameBytes.toString('utf8');
      let record = directory.subarray(p, next);
      p = next;
      if (/^META-INF\/([^/]+\.(SF|RSA|DSA|EC)|MANIFEST\.MF)$/i.test(name)) continue; // the old signature
      const data = pending.get(name);
      if (data) {
        pending.delete(name);
        // Stored, not compressed, with its data on a boundary: libraries are mapped straight from the APK.
        const align = name.endsWith('.so') ? PAGE : 4, padding = -(write + 30 + nameLength) & (align - 1);
        const head = Buffer.concat([u16(10), u16(0), u16(0), record.subarray(12, 16), u32(zlib.crc32(data)), u32(data.length), u32(data.length), u16(nameLength)]);
        // An extra field needs 4 bytes of its own; Android's own tools pad with zeros in the same way.
        const local = Buffer.concat([u32(0x04034b50), head, u16(padding), nameBytes, Buffer.alloc(padding)]);
        fs.writeSync(fd, local, 0, local.length, write);
        fs.writeSync(fd, data, 0, data.length, write + local.length);
        record = Buffer.concat([u32(0x02014b50), record.subarray(4, 6), head, u16(0), u16(0), u16(0), record.subarray(36, 42), u32(write), nameBytes]);
        write += local.length + data.length;
      }
      records.push(record);
    }
    if (pending.size) throw new Error(`the APK has no ${[...pending.keys()][0]}`);

    const newDirectory = Buffer.concat(records);
    end.writeUInt16LE(records.length, 8); end.writeUInt16LE(records.length, 10);
    end.writeUInt32LE(newDirectory.length, 12);
    end.writeUInt32LE(write, 16); // signed as if the directory followed the entries directly
    const block = signingBlock(contentDigest(fd, write, newDirectory, end), localKey(keyFile));
    end.writeUInt32LE(write + block.length, 16);
    const rest = Buffer.concat([block, newDirectory, end]);
    fs.writeSync(fd, rest, 0, rest.length, write);
  } catch (e) { fs.closeSync(fd); fs.rmSync(work, { force: true }); throw e; }
  fs.closeSync(fd);
  fs.renameSync(work, file);
}
