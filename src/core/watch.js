// Follows a game that Steam was asked to start: loading, in view, ended, and if it ended badly, why.
// Steam does not report this to us, so it is read from the logs Steam and SteamVR keep as they go.
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { logsDir, steamRoot } from './platform.js';
import { gameIdOf } from './steam.js';

const steamLogs = () => process.env.ITCH_FRAME_STEAM_LOGS || path.join(steamRoot, 'logs');

/** The whole lines added to a log since the last look. Starts at its present end. */
class NewLines {
  constructor(file) { this.file = file; this.rest = ''; this.offset = this.size(); }
  size() { try { return fs.statSync(this.file).size; } catch { return 0; } }
  read() {
    const now = this.size();
    if (now < this.offset) { this.offset = 0; this.rest = ''; } // a new log was begun
    if (now === this.offset) return [];
    const chunk = Buffer.alloc(now - this.offset), fd = fs.openSync(this.file, 'r');
    try { this.offset += fs.readSync(fd, chunk, 0, chunk.length, this.offset); } finally { fs.closeSync(fd); }
    const lines = (this.rest + chunk.toString('latin1')).split('\n');
    this.rest = lines.pop();
    return lines;
  }
}

// --- why it failed ------------------------------------------------------------

const NOISE = /VALVE_rpo|OpenXR-Loader|^Proton: |vrclient|ld\.so: object .* cannot be preloaded|Game Recording|(Adding|Removing) process \d+|steam-launch-wrapper|^chdir |Gamescope WSI|^ATTENTION: default value|Fossilize INFO|^\s*$|^\d\d-\d\d \d\d:\d\d:\d\d\.\d+ /; // the last is Android's system log
const INSTALL = {
  INSTALL_FAILED_OLDER_SDK: 'It needs a newer Android than the Frame has.',
  INSTALL_FAILED_NO_MATCHING_ABIS: 'It has no version for the Frame’s ARM64 processor.',
  INSTALL_FAILED_INSUFFICIENT_STORAGE: 'There is not enough free storage to install it.',
  INSTALL_FAILED_MISSING_SHARED_LIBRARY: 'It needs a system library that the Frame’s Android runtime does not have.',
};
/** Known messages, most telling first. Each gives a sentence. */
const CAUSES = [
  [/APP_ACTIVITY is empty|malformed \.apk metadata/, () => 'The Android runtime found no screen to start in it. Installing it again may repair that.'],
  [/Failure \[(INSTALL_[A-Z_]+)(?:: ([^\]]*))?/, m => INSTALL[m[1]] ?? `Android refused to install it: ${m[2] || m[1]}.`],
  [/App installation failed/, () => 'Android could not install it.'],
  [/error while loading shared libraries: ([^:]+):/, m => `It needs the library ${m[1]}, which is missing.`],
  [/version `?([A-Z]+(?:XX)?_[\d.]+)'? not found/, m => `It needs a newer system library (${m[1]}).`],
  [/import_dll Library (\S+) .*not found/, m => `It needs the Windows file ${m[1]}, which is missing.`],
  [/Exec format error/, () => 'It is built for another kind of processor.'],
  [/((?:Unhandled|Uncaught) [Ee]xception.*)/, m => `It crashed: ${m[1]}`],
  [/(Segmentation fault|SIGSEGV|core dumped|Illegal instruction|Aborted)/, m => `It crashed (${m[1]}).`],
  [/((?:fatal|FATAL|panic)[^a-z].*)/, m => `It stopped with: ${m[1]}`],
];
const plain = line => line.replace(/\x1b\[[\d;]*m/g, '').trim();
const short = text => text.length > 260 ? `${text.slice(0, 257)}…` : text;

/** What Android wrote about a crash, or null. Lepton saves it when a game ends early. */
function androidCrash(appid, since) {
  const file = path.join(steamLogs(), `lepton-logcats/steamlaunch-${appid}/logcat-crash.log`);
  let text;
  try { if (fs.statSync(file).mtimeMs < since) return null; text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const says = text.split('\n').map(line => line.replace(/^.*?\b(AndroidRuntime|DEBUG)\s*: ?/, ''));
  const causes = says.filter(line => /^Caused by: /.test(line)).map(line => line.slice(11));
  const thrown = causes.at(-1) ?? says[says.findIndex(line => /^Process: /.test(line)) + 1 || -1];
  const native = /signal \d+ \((SIG[A-Z]+)\)/.exec(text)?.[1], abort = /Abort message: '([^']+)'/.exec(text)?.[1];
  const what = thrown ?? (native && (abort ? `${native}: ${abort}` : native));
  return what ? { reason: `It crashed: ${what}`, text } : null;
}

/** The likely cause of an early end, in a sentence, from what the game printed. */
export function explain(lines) {
  const told = lines.map(plain).filter(line => !NOISE.test(line));
  for (const [pattern, say] of CAUSES) {
    const match = told.map(line => pattern.exec(line)).findLast(Boolean);
    if (match) return short(say(match));
  }
  const complaint = told.findLast(line => /\b(error|failed|cannot|could not|unable to)\b/i.test(line));
  return complaint ? short(`The last problem it reported: ${complaint}`) : 'It ended without saying why.';
}

// --- following it -------------------------------------------------------------

/** True while Steam's own parent process of the game is there. */
function processAlive(appid) {
  const marker = `AppId=${appid}`;
  try {
    return fs.readdirSync('/proc').some(pid => {
      if (!/^\d+$/.test(pid)) return false;
      try { const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0'); return args[1] === 'SteamLaunch' && args[2] === marker; } catch { return false; }
    });
  } catch { return false; }
}

const STAGES = [
  [/Waiting for boot/, 'Starting Android'],
  [/^Installing .*\.apk/, 'Installing it into Android'],
  [/Waiting for app .* to exit/, 'Opening the game'],
  [/Proton: Upgrading prefix|wineboot|Proton: Error while copying/, 'Preparing Windows'],
];

/**
 * Follows one start. Call it before Steam is asked to start the game.
 * @param {{id:string, kind:string, vr:boolean}} game @param {number} appid
 * @param {(change:{state:'loading'|'running'|'ended'|'failed', text?:string, vr?:boolean, log?:string}) => void} report
 * @param {{interval?:number, patience?:number, flatAfter?:number, alive?:(appid:number)=>boolean}} [options]
 *   patience: how long Steam may take to begin; flatAfter: how long a VR game may show only a flat window
 * @returns {{cancel:()=>void, finished:Promise<void>}} cancel: the end that follows is the player's wish
 */
export function watchStart(game, appid, report, { interval = 200, patience = 120_000, flatAfter = 30_000, alive = processAlive } = {}) {
  const output = new NewLines(path.join(steamLogs(), 'steam_output.log'));
  const scenes = new NewLines(path.join(steamLogs(), 'vrserver.txt'));
  const panels = new NewLines(path.join(steamLogs(), 'vrwebhelper_systemui.txt'));
  const actions = new NewLines(path.join(steamLogs(), 'console_log.txt')), refused = new RegExp(`\\[AppID ${appid}, .*LaunchApp failed with (\\w+)`);
  const gameId = gameIdOf(appid);
  const isScene = new RegExp(`StartSceneApplicationTransitionFromProcess\\(.*\\bsteam\\.app\\.${appid}\\)`);
  const isPanel = new RegExp(`Created: valve\\.steam\\.desktopgame\\.${appid}$`);
  const since = Date.now() - 1000;
  let cancelled = false, begun = false, running = false, panelAt = 0, stage = '', said = [];

  const log = () => {
    const file = path.join(logsDir, `${game.id}.log`), crash = game.kind === 'android' ? androidCrash(appid, since) : null;
    try {
      fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(file, [...said.map(plain).filter(line => !NOISE.test(line)), ...(crash ? ['', crash.text] : [])].join('\n') + '\n');
    } catch { return { crash }; }
    return { crash, file };
  };
  const show = vr => { running = true; report({ state: 'running', vr, ...(game.vr && !vr ? { text: 'It opened as a flat window, not in VR.' } : {}) }); };

  async function follow() {
    const asked = Date.now();
    for (let turn = 0; ; turn++, await sleep(interval)) {
      const lines = output.read(), scene = scenes.read().some(line => isScene.test(line));
      if (panels.read().some(line => isPanel.test(line.trimEnd()))) panelAt ||= Date.now();
      let over = false;
      for (const line of lines) {
        if (line.includes(`for gameID ${gameId}`) && line.startsWith('Adding')) begun = true;
        else if (line.includes(`game stopped [gameid=${gameId}]`)) over = begun;
        else if (begun) {
          said.push(line);
          const next = STAGES.find(([pattern]) => pattern.test(plain(line)))?.[1];
          if (next && next !== stage && !running) report({ state: 'loading', text: stage = next });
        }
      }
      if (said.length > 4000) said = said.slice(-2000);

      if (!running && scene) show(true);
      // A VR game may first open a window on the side; give it time to go on into VR.
      else if (!running && panelAt && (!game.vr || Date.now() - panelAt > flatAfter)) show(false);

      // The log can miss the end, so now and then look at the processes as well.
      if (!over && begun && turn % 10 === 9 && !alive(appid)) { await sleep(interval * 3); over = !alive(appid); said.push(...output.read()); }
      if (over) {
        await sleep(interval * 3); // Lepton saves Android's log about now
        said.push(...output.read());
        const byHand = cancelled || said.some(line => /Signal SIG(INT|TERM) received, killing container/.test(line));
        const { crash, file } = log();
        if (byHand || (running && !crash)) return report({ state: 'ended' });
        return report({ state: 'failed', text: crash ? short(crash.reason) : explain(said), log: file });
      }
      const refusal = actions.read().map(line => refused.exec(line)?.[1]).find(Boolean);
      if (!begun && refusal) return report({ state: 'failed', text: `Steam refused to start it (${refusal.replace('_', ' ')}). One of the tools it needs may be missing or still updating.` });
      if (!begun && cancelled) return report({ state: 'ended' });
      if (!begun && Date.now() - asked > patience) return report({ state: 'failed', text: 'Steam did not start it. Steam may be waiting for an answer or an update; look at its window.' });
    }
  }
  return { cancel() { cancelled = true; }, finished: follow() };
}
