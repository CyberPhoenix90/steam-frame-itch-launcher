// itch.io over its public interfaces only: the data.json every game page has,
// and the documented API (https://itch.io/docs/api/serverside) with the user's
// own key. Without a key, downloads come from the itch.io view in the app,
// where the user signs in and presses itch's own buttons.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { downloadsDir, home } from './platform.js';

const AGENT = 'steam-frame-itch-launcher (unofficial)';
export const keyFile = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'itch-frame/api-key');

export function apiKey() {
  if (process.env.ITCH_API_KEY) return process.env.ITCH_API_KEY.trim();
  try { return fs.readFileSync(keyFile, 'utf8').trim() || null; } catch { return null; }
}

/** The game page a URL on itch.io belongs to, or null. */
export function gamePage(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const name = u.pathname.split('/')[1];
  if (u.protocol !== 'https:' || u.port || !/^[a-z0-9_-]+\.itch\.io$/i.test(u.hostname) || /^(www|api|static|img)\./i.test(u.hostname) || !name) return null;
  return `https://${u.hostname}/${name}`;
}

export async function gameInfo(url) {
  const page = gamePage(url);
  if (!page) throw new Error('not an itch.io game page');
  const response = await fetch(`${page}/data.json`, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`itch.io answered ${response.status}`);
  const data = await response.json();
  if (!data.id) throw new Error('itch.io does not know this game');
  return { id: data.id, title: data.title, cover: data.cover_image ?? null, url: page };
}

async function api(route, options = {}) {
  const key = apiKey();
  if (!key) throw new Error(`no itch.io API key (put one in ${keyFile})`);
  const response = await fetch(`https://api.itch.io${route}`, {
    ...options, headers: { authorization: `Bearer ${key}`, 'user-agent': AGENT }, signal: options.signal ?? AbortSignal.timeout(20_000),
  });
  if (response.status >= 400) throw new Error(`itch.io API: ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response;
}

export async function uploads(gameId) {
  const { uploads: list } = await (await api(`/games/${Number(gameId)}/uploads`)).json();
  return Array.isArray(list) ? list : []; // an empty Lua table arrives as {}
}

/** Downloads one upload with the API key. @returns {Promise<string>} the file */
export async function downloadUpload(upload) {
  const found = await api(`/uploads/${Number(upload.id)}/download`, { redirect: 'manual' });
  const location = found.headers.get('location');
  if (!location) throw new Error('itch.io gave no download address');
  // The storage address is signed; the key must not be sent there.
  const response = await fetch(location, { headers: { 'user-agent': AGENT } });
  if (!response.ok) throw new Error(`the download failed: ${response.status}`);
  const file = downloadPath(upload.filename || `upload-${upload.id}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file));
  return file;
}

/** A fresh path in the downloads folder that keeps the upload's own name. */
export function downloadPath(name) {
  fs.mkdirSync(downloadsDir, { recursive: true });
  const safe = path.basename(name).replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/^\.+/, '') || 'download';
  return path.join(fs.mkdtempSync(path.join(downloadsDir, 'dl-')), safe);
}

/** Removes a finished download and the folder downloadPath made for it. */
export function discardDownload(file) {
  if (path.dirname(path.dirname(file)) === downloadsDir) fs.rmSync(path.dirname(file), { recursive: true, force: true });
}
