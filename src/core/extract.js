// Unpacks a downloaded archive into a new, empty directory.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { which } from './platform.js';

const run = promisify(execFile);

function commandFor(file, destination) {
  const head = Buffer.alloc(8), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
  const magic = head.toString('latin1');
  // bsdtar (on SteamOS) reads every format below and refuses paths that leave the destination.
  if (which('bsdtar')) return ['bsdtar', ['-xf', file, '-C', destination, '--no-same-owner']];
  if (magic.startsWith('PK')) return ['unzip', ['-q', '-o', file, '-d', destination]];
  if (magic.startsWith('7z')) return ['7z', ['x', '-y', `-o${destination}`, file]];
  if (magic.startsWith('Rar!')) return ['unrar', ['x', '-y', '-idq', file, destination + '/']];
  return ['tar', ['-xf', file, '-C', destination, '--no-same-owner']];
}

/** Refuses an unpacked tree in which a link leads outside it. */
function checkLinks(root) {
  const real = fs.realpathSync(root), pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isSymbolicLink()) {
        const target = path.resolve(fs.realpathSync(dir), fs.readlinkSync(full));
        if (target !== real && !target.startsWith(real + path.sep)) throw new Error(`the archive has a link that leaves its folder: ${path.relative(root, full)}`);
      }
    }
  }
}

export async function extract(file, destination) {
  fs.mkdirSync(destination);
  const [command, args] = commandFor(file, destination);
  try {
    await run(command, args, { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`cannot unpack this archive: ${command} is not installed`);
    throw new Error(`cannot unpack this archive: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  }
  checkLinks(destination);
}
