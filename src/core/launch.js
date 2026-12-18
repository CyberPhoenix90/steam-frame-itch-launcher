// Starts an installed game. On the Frame, Steam starts it; elsewhere we do.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import * as library from './library.js';
import { compatData, dataRoot, logsDir, onFrame, runtimes, which } from './platform.js';
import * as steam from './steam.js';
import { explain, watchStart } from './watch.js';

/** Steam's compatibility tool for each kind. Without one, Steam takes Proton even for a Linux program. */
const COMPAT = { windows: 'proton-stable', android: 'lepton', 'linux-x64': 'SteamLinuxRuntime_sniper', 'linux-arm64': 'steamlinuxruntime_steamrt4-arm64' };

// Proton silences Wine's own messages. These two kinds say which file is missing and where a game crashed.
const WINE_SAYS = 'WINEDEBUG=-all,err+module,err+seh %command%';

/** The launch options for a flat Android game. The script is kept with the games, which may outlive the launcher. */
function screenOptions() {
  const script = path.join(dataRoot, 'android-screen.sh');
  fs.copyFileSync(path.join(import.meta.dirname, 'android-screen.sh'), `${script}.new`);
  fs.chmodSync(`${script}.new`, 0o755);
  fs.renameSync(`${script}.new`, script);
  return `"${script}" %command%`;
}

/**
 * Puts a game into Steam's library as it is now. Its app id stays with the game: Steam files saves under it.
 * @returns {Promise<object>} the game's record, with that id
 */
export async function putInSteam(game) {
  game = library.fitScreen(game);
  const options = game.kind === 'windows' ? WINE_SAYS : game.kind === 'android' && !game.vr ? screenOptions() : '';
  const appid = await steam.putTitle({
    appid: game.appid ?? null, name: game.title, program: path.join(game.directory, game.target),
    vr: game.vr, options, compatTool: COMPAT[game.kind],
  });
  return appid === game.appid ? game : library.save({ ...library.get(game.id), appid });
}

function directCommand(game) {
  const program = path.join(game.directory, game.target);
  if (game.kind === 'windows') {
    const prefix = path.join(dataRoot, 'prefixes', game.id);
    fs.mkdirSync(prefix, { recursive: true });
    if (which('umu-run')) return { command: 'umu-run', args: [program], env: { WINEPREFIX: prefix, GAMEID: 'umu-default' } };
    return { command: 'wine', args: [program], env: { WINEPREFIX: prefix } };
  }
  return { command: program, args: [], env: {} };
}

/**
 * Starts a game and tells how it goes, until it ends.
 * @param {object} game
 * @param {(change:{state:'loading'|'running'|'ended'|'failed', text?:string, vr?:boolean, log?:string}) => void} [report]
 *   loading: text says with what; running: it is in view; failed: text says why, log is a file with its output
 * @returns {Promise<{via:string, stop:()=>Promise<void>}>}
 */
export async function launch(game, report = () => {}) {
  if (game.kind === 'web') throw new Error('web games are opened by the app window');
  const runtime = runtimes()[game.kind];
  if (!runtime.ok) throw new Error(runtime.via);
  return onFrame ? launchWithSteam(game, runtime, report) : launchDirectly(game, runtime, report);
}

/**
 * Ends a game on the Frame. Steam can end an Android game without Lepton closing its container, which then
 * runs on unseen; so that container, named after the game's app id, is closed here if it is still there.
 */
export async function stop(game) {
  if (!game.appid) return;
  await steam.endTitle(game.appid);
  if (game.kind !== 'android') return;
  const container = `lepton-steamlaunch-${game.appid}`, podman = (...args) => promisify(execFile)('podman', args);
  for (let i = 0; i < 12; i++) {
    await sleep(500);
    const { stdout } = await podman('ps', '--format', '{{.Names}}');
    if (!stdout.split('\n').includes(container)) { if (i > 3) return; continue; } // it may only be on its way up
    if (i >= 8) await podman('rm', '--force', '--time', '2', container);
  }
}

async function launchWithSteam(game, runtime, report) {
  game = await putInSteam(game);
  const watch = watchStart(game, game.appid, change => {
    if (change.state === 'running' && change.vr) steam.closeDashboard().catch(e => console.log(`The dashboard may still be open: ${e.message}`));
    report(change);
  });
  await steam.runTitle(game.appid).catch(e => { watch.cancel(); throw e; });
  return { via: `Steam, ${runtime.via}`, async stop() { watch.cancel(); await stop(game); } };
}

async function launchDirectly(game, runtime, report) {
  fs.mkdirSync(logsDir, { recursive: true });
  const log = path.join(logsDir, `${game.id}.log`), out = fs.openSync(log, 'w');
  const { command, args, env } = directCommand(game);
  const child = spawn(command, args, { cwd: path.dirname(path.join(game.directory, game.target)), env: { ...process.env, ...env }, detached: true, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  let stopped = false;
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  // There is no word of its window here; a game that lives this long has most likely opened one.
  const settled = setTimeout(() => report({ state: 'running' }), 3000);
  child.once('exit', code => {
    clearTimeout(settled);
    report(stopped || code === 0 ? { state: 'ended' } : { state: 'failed', text: explain(fs.readFileSync(log, 'utf8').split('\n')), log });
  });
  return { via: runtime.via, async stop() { stopped = true; try { process.kill(-child.pid); } catch { /* already gone */ } } };
}

/** Deletes a game with its saves and, on the Frame, its entry in Steam. */
export async function uninstall(id) {
  const game = library.remove(id);
  if (!onFrame || !game.appid) return game;
  await steam.removeTitle(game.appid).catch(e => console.log(`Its entry in Steam stays: ${e.message}`));
  await removeCompatData(game.appid).catch(e => console.log(`Its Steam data stays: ${e.message}`));
  return game;
}

/** Steam leaves this behind, and another install would not find it: that gets a new app id. */
async function removeCompatData(appid) {
  // Steam's own games have small ids; those are none of our business.
  if (!Number.isInteger(appid) || appid < 0x80000000) return;
  const folder = path.join(compatData, String(appid));
  if (!fs.existsSync(folder)) return;
  // Files written in Lepton's container belong to its users, which only podman may act as.
  try { fs.rmSync(folder, { recursive: true }); } catch { await promisify(execFile)('podman', ['unshare', 'rm', '-rf', folder]); }
}
