// The pictures of installed games, kept on this device: the library works offline and itch.io is asked once.
import fs from 'node:fs';
import path from 'node:path';
import * as library from './library.js';
import { coversDir } from './platform.js';

const TYPES = [['89504e47', 'image/png'], ['ffd8ff', 'image/jpeg'], ['47494638', 'image/gif'], ['52494646', 'image/webp']];
const MAX = 20 * 1024 * 1024;
const typeOf = data => TYPES.find(([magic]) => data.toString('hex', 0, 4).startsWith(magic))?.[1] ?? null;
const busy = new Map();

/** @returns {Promise<{data:Buffer, type:string}|null>} */
export async function cover(id) {
  const game = library.get(id), file = path.join(coversDir, id);
  try { const data = fs.readFileSync(file); return { data, type: typeOf(data) }; } catch { /* not kept yet */ }
  if (!game.cover || !/^https:\/\/img\.itch\.zone\//.test(game.cover)) return null;
  if (!busy.has(id)) busy.set(id, fetchCover(game.cover, file).finally(() => busy.delete(id)));
  return busy.get(id);
}

async function fetchCover(url, file) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return null;
  const data = Buffer.from(await response.arrayBuffer()), type = typeOf(data);
  if (!type || data.length > MAX) return null;
  fs.mkdirSync(coversDir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, data);
  fs.renameSync(`${file}.tmp`, file);
  return { data, type };
}
