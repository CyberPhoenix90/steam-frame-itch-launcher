// Where we are running, and where things live there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function osRelease() {
  try {
    return Object.fromEntries(fs.readFileSync('/etc/os-release', 'utf8').split('\n')
      .map(l => /^([A-Z_]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
  } catch { return {}; }
}

const release = osRelease();
export const home = os.homedir();
/** True on the headset itself (SteamOS, VR variant, ARM64). */
export const onFrame = release.ID === 'steamos' && release.VARIANT_ID === 'vr' && process.arch === 'arm64';
export const steamRoot = path.join(home, '.local/share/Steam');
export const steamCommon = path.join(steamRoot, 'steamapps/common');
export const dataRoot = process.env.ITCH_FRAME_DATA || path.join(home, '.local/share/itch-frame');
export const recordsDir = path.join(dataRoot, 'library');
export const downloadsDir = path.join(dataRoot, 'downloads');
export const logsDir = path.join(dataRoot, 'logs');
export const coversDir = path.join(dataRoot, 'covers');
export const compatData = path.join(steamRoot, 'steamapps/compatdata');
/** What starts the launcher. An installed one is reached through "current", which outlives updates. */
export const startScript = path.resolve(import.meta.dirname, '../../..').replace(/\/versions\/[^/]+$/, '/current') + '/itch-frame.sh';
export const gamesDir = process.env.ITCH_FRAME_GAMES || path.join(dataRoot, 'games');

export const kindOrder = process.arch === 'arm64'
  ? ['linux-arm64', 'windows', 'linux-x64', 'android', 'web']
  : ['linux-x64', 'windows', 'linux-arm64', 'android', 'web'];

const has = p => fs.existsSync(p);
export function which(tool) {
  for (const dir of (process.env.PATH || '').split(':')) if (dir && has(path.join(dir, tool))) return path.join(dir, tool);
  return null;
}

/** The runtimes found on this machine: what each kind of game needs, and whether it is there. */
export function runtimes() {
  if (onFrame) {
    const tool = (...names) => names.map(n => path.join(steamCommon, n)).find(has) ?? null;
    const proton = tool('Proton 11.0 (ARM64)', 'Proton Experimental (ARM64)');
    const fex = tool('FEX-Emu'), sniper = tool('SteamLinuxRuntime_sniper'), lepton = tool('Lepton'), native = tool('SteamLinuxRuntime_4-arm64');
    return {
      web: { ok: true, via: 'Built-in browser' },
      'linux-arm64': { ok: !!native, via: native ? 'Steam Linux Runtime 4.0' : 'Steam Linux Runtime 4.0 is not installed', missing: native ? [] : [4185400] },
      windows: { ok: !!proton, via: proton ? path.basename(proton) : 'Proton (ARM64) is not installed', missing: proton ? [] : [4628740] },
      'linux-x64': { ok: !!(fex && sniper), via: fex && sniper ? 'FEX + Steam Linux Runtime 3.0' : 'FEX or Steam Linux Runtime 3.0 is not installed', missing: [...(fex ? [] : [3127680]), ...(sniper ? [] : [1628350])] },
      android: { ok: !!lepton, via: lepton ? 'Lepton' : 'Lepton is not installed', missing: lepton ? [] : [3029110] },
    };
  }
  const umu = which('umu-run'), wine = which('wine');
  return {
    web: { ok: true, via: 'Built-in browser' },
    'linux-arm64': { ok: process.arch === 'arm64', via: process.arch === 'arm64' ? 'native' : 'needs an ARM64 machine' },
    'linux-x64': { ok: process.arch === 'x64', via: process.arch === 'x64' ? 'native' : 'needs an x86-64 machine' },
    windows: { ok: !!(umu || wine), via: umu ? 'Proton (umu-run)' : wine ? 'Wine' : 'umu-run or Wine is not installed' },
    android: { ok: false, via: 'APKs only run on the Frame' },
  };
}

export const describe = () => ({ onFrame, name: release.PRETTY_NAME ?? os.type(), version: release.VERSION_ID ?? '', build: release.BUILD_ID ?? '', arch: process.arch });
