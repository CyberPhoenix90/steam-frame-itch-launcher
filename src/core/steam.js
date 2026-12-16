// Talks to the Steam client running on this headset.
//
// The Frame always starts Steam with its UI's debugging port open on loopback (RUNSTEAM.sh), whether or not
// Developer Mode is on. Through it we use the same calls Steam's own pages use: a game becomes an ordinary
// non-Steam title, and Steam owns its process, so it gets its own panel or VR scene and the right
// compatibility tool. Nothing here needs root.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { home, steamRoot } from './platform.js';

const address = () => `http://127.0.0.1:${process.env.ITCH_FRAME_STEAM_PORT || 8080}/json`;

export function steamRunning() {
  try { process.kill(Number(fs.readFileSync(path.join(home, '.steam/steam.pid'), 'utf8')), 0); return true; } catch { return false; }
}

/** Runs JavaScript in the Steam client's UI and returns its result. */
export async function evaluate(expression, timeout = 10_000) {
  let targets;
  try { targets = await (await fetch(address(), { signal: AbortSignal.timeout(3000) })).json(); } catch { throw new Error(steamRunning() ? 'in desktop mode Steam does not take games from the launcher; switch back first' : 'the Steam client is not running'); }
  const url = targets.find(t => t.title === 'SharedJSContext')?.webSocketDebuggerUrl;
  if (!url) throw new Error('the Steam client is still starting');
  const socket = new WebSocket(url);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the Steam client did not answer')), timeout);
      const finish = (done, value) => { clearTimeout(timer); done(value); };
      socket.onerror = () => finish(reject, new Error('the Steam client refused the connection'));
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        if (message.error || message.result.exceptionDetails) finish(reject, new Error(`Steam: ${message.error?.message ?? message.result.exceptionDetails.exception?.description ?? 'script error'}`));
        else finish(resolve, message.result.result.value);
      };
    });
  } finally { socket.close(); }
}
/** Calls a function inside the Steam client with plain values. */
const inSteam = (f, ...args) => evaluate(`(() => {
  // Before that its library looks empty, and we would add everything again.
  if (globalThis.App?.GetServicesInitialized?.() === false) throw new Error('still starting');
  return (${f})(${args.map(a => JSON.stringify(a ?? null)).join(',')});
})()`);

const isOurs = appid => inSteam(`id => appStore.allApps.some(a => a.appid === id && a.app_type === 0x40000000)`, appid);

/**
 * Makes a program a title in Steam's library, or brings its existing one up to date.
 * @param {{appid?:number|null, name:string, program:string, options?:string, vr?:boolean, compatTool?:string}} title
 * @returns {Promise<number>} its app id, which later calls need
 */
export async function putTitle({ appid = null, name, program, options = '', vr = false, compatTool = '' }) {
  if (appid === null || !await isOurs(appid)) {
    appid = await inSteam(`(name, program) => SteamClient.Apps.AddShortcut(name, program, '', '')`, name, program);
    for (let i = 0; !await isOurs(appid); i++) { if (i === 40) throw new Error('Steam did not add the game to its library'); await sleep(125); }
  }
  await inSteam(`async (id, name, program, folder, options, vr, tool) => {
    const apps = SteamClient.Apps;
    apps.SetShortcutName(id, name);
    apps.SetShortcutExe(id, '"' + program + '"');
    apps.SetShortcutStartDir(id, folder);
    apps.SetShortcutLaunchOptions(id, options);
    apps.SetShortcutIsVR(id, vr);
    await apps.SpecifyCompatTool(id, tool);
  }`, appid, name, program, `${path.dirname(program)}/`, options, !!vr, compatTool);
  return appid;
}

/** The app id of the title that runs this program, or null. */
export const findTitle = program => inSteam(`async program => {
  for (const app of appStore.allApps.filter(a => a.app_type === 0x40000000)) {
    const exe = await new Promise(resolve => {
      const timer = setTimeout(resolve, 1500), watch = SteamClient.Apps.RegisterForAppDetails(app.appid, d => { if (d) { clearTimeout(timer); resolve(d.strShortcutExe); setTimeout(() => watch.unregister()); } });
    });
    if (exe && exe.replace(/^"|"$/g, '') === program) return app.appid;
  }
  return null;
}`, program);

/** Whether Steam's own file lists a title that runs this program. Steam may know of it before its library is loaded. */
export function inShortcutsFile(program) {
  const users = path.join(steamRoot, 'userdata');
  try { return fs.readdirSync(users).some(user => { try { return fs.readFileSync(path.join(users, user, 'config/shortcuts.vdf')).includes(program); } catch { return false; } }); } catch { return false; }
}

export const removeTitle = appid => inSteam(`async id => {
  if (!appStore.allApps.some(a => a.appid === id && a.app_type === 0x40000000)) return;
  for (const place of [0, 1, 2, 3]) await SteamClient.Apps.ClearCustomArtworkForApp(id, place); // else the files stay
  SteamClient.Apps.RemoveShortcut(id);
}`, appid);

/** @param {'capsule'|'hero'|'logo'|'header'|'icon'} place @param {Buffer} png */
export const setArtwork = (appid, place, png) => inSteam(`(id, data, type) => SteamClient.Apps.SetCustomArtworkForApp(id, data, 'png', type)`,
  appid, png.toString('base64'), ['capsule', 'hero', 'logo', 'header', 'icon'].indexOf(place));
export const setIcon = (appid, file) => inSteam(`(id, file) => { SteamClient.Apps.SetShortcutIcon(id, file); }`, appid, file);

/** Steam's 64-bit id of a running non-Steam title. */
export const gameIdOf = appid => ((BigInt(appid) << 32n) | 0x02000000n).toString();
export const runTitle = appid => inSteam(`id => { SteamClient.Apps.RunGame(id, '', -1, 100); }`, gameIdOf(appid));
export const endTitle = appid => inSteam(`id => { SteamClient.Apps.TerminateApp(id, false); }`, gameIdOf(appid));

/** Opens Steam's own dialog to install one of its tools, such as Lepton. */
export const installTool = appid => inSteam(`id => { SteamClient.URL.ExecuteSteamURL('steam://install/' + id); }`, Number(appid));

/**
 * Closes the SteamVR dashboard over a VR game that just started, as Steam's own Resume button does.
 * SteamVR moves our panel into the dashboard at that moment, which opens the dashboard; for flat
 * games it closes the dashboard itself. Stops after a moment: later the player opened it on purpose.
 */
export const closeDashboard = (duration = 1500) => inSteam(`async duration => {
  const { VROverlay } = SteamClient.OpenVR;
  for (const end = Date.now() + duration; Date.now() < end; await new Promise(next => setTimeout(next, 100)))
    if (await VROverlay.IsDashboardVisible()) VROverlay.HideDashboard();
}`, duration);
