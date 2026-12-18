// The launcher's own entry in Steam's library.
import fs from 'node:fs';
import path from 'node:path';
import { dataRoot, startScript } from './platform.js';
import * as steam from './steam.js';

const NAME = 'itch.io launcher';
/** Without a tool Steam uses Proton. No tool starts a program outside a container, so itch-frame.sh leaves it by itself. */
const RUNTIME = 'steamlinuxruntime_steamrt4-arm64';
const assets = path.resolve(import.meta.dirname, '../../assets');
const noteFile = path.join(dataRoot, 'steam.json');
const { version } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'));
const note = () => { try { return JSON.parse(fs.readFileSync(noteFile, 'utf8')); } catch { return {}; } };

/**
 * Puts the launcher into Steam's library, with its pictures.
 * @param {{onlyIfThere?:boolean}} [options] leave it alone if the user took it out
 * @returns {Promise<number|null>} its app id
 */
export async function addLauncher({ onlyIfThere = false } = {}) {
  let appid = await steam.findTitle(startScript);
  if (appid === null && onlyIfThere) return null;
  if (appid === null && steam.inShortcutsFile(startScript)) throw new Error('Steam is still loading its library');
  if (appid !== null && note().appid === appid && note().version === version) return appid;
  appid = await steam.putTitle({ appid, name: NAME, program: startScript, compatTool: RUNTIME });
  for (const place of ['capsule', 'header', 'hero', 'logo']) await steam.setArtwork(appid, place, fs.readFileSync(path.join(assets, 'steam', `${place}.png`)));
  await steam.setIcon(appid, path.join(path.dirname(startScript), 'app/assets/icon.png'));
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(noteFile, JSON.stringify({ appid, version }));
  return appid;
}

export async function removeLauncher() {
  const appid = await steam.findTitle(startScript);
  if (appid !== null) await steam.removeTitle(appid);
  fs.rmSync(noteFile, { force: true });
}
