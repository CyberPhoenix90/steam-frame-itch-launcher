#!/usr/bin/env node
// The launcher without its window; for tests and for use over SSH.
import path from 'node:path';
import * as itch from '../src/core/itch.js';
import { launch, putInSteam, stop, uninstall } from '../src/core/launch.js';
import * as library from '../src/core/library.js';
import { describe, onFrame, runtimes } from '../src/core/platform.js';
import { addLauncher, removeLauncher } from '../src/core/self.js';
import { steamRunning } from '../src/core/steam.js';

const usage = `itch-frame doctor                       what this machine can run
itch-frame list                         installed games
itch-frame install FILE [TITLE]         install a downloaded zip, APK or program
itch-frame uploads GAME_URL             a game's files (needs an itch.io API key)
itch-frame get GAME_URL UPLOAD_ID       download and install one of them
itch-frame vr ID on|off                 mark a game as VR
itch-frame launch|stop|remove ID
itch-frame add-to-steam                 put the launcher in the Steam library (on the Frame)
itch-frame remove-from-steam            take it out again; the games stay`;

const [command, ...args] = process.argv.slice(2);
const commands = {
  doctor() {
    const { name, version, build, arch } = describe();
    console.log(`${name} ${version} ${build} (${arch})${onFrame ? ', Steam Frame' : ''}`);
    if (onFrame) console.log(`Steam client: ${steamRunning() ? 'running' : 'not running'}`);
    for (const [kind, { ok, via }] of Object.entries(runtimes())) console.log(`  ${ok ? 'ok ' : 'no '} ${kind.padEnd(12)} ${via}`);
  },
  list() { for (const g of library.list()) console.log(`${g.id}  ${g.title}  [${g.kind}${g.vr ? ', VR' : ''}]  ${g.target ?? g.online}`); },
  async install(file, title) { console.log(JSON.stringify(await library.installFile(path.resolve(file), { title }), null, 2)); },
  async uploads(url) {
    for (const u of await itch.uploads((await itch.gameInfo(url)).id)) console.log(`${u.id}  ${u.display_name || u.filename}  ${u.type ?? ''}  ${JSON.stringify(u.traits ?? [])}`);
  },
  async get(url, uploadId) {
    const info = await itch.gameInfo(url);
    const upload = (await itch.uploads(info.id)).find(u => String(u.id) === uploadId);
    if (!upload) throw new Error('this game has no such upload');
    const file = await itch.downloadUpload(upload);
    try { console.log(JSON.stringify(await library.installFile(file, { ...info, upload: upload.filename }), null, 2)); } finally { itch.discardDownload(file); }
  },
  async vr(id, value) {
    const game = library.setVr(id, value === 'on');
    if (onFrame && game.appid) await putInSteam(game);
  },
  async launch(id) {
    let settle; const settled = new Promise(resolve => { settle = resolve; });
    const { via } = await launch(library.get(id), change => {
      console.log(`${change.state}${change.vr ? ' in VR' : ''}${change.text ? `: ${change.text}` : ''}${change.log ? ` (${change.log})` : ''}`);
      if (change.state !== 'loading') settle(change.state);
    });
    console.log(`started with ${via}`);
    process.exit(await settled === 'failed' ? 1 : 0); // the game goes on without us
  },
  stop: id => stop(library.get(id)),
  async 'add-to-steam'() {
    if (!onFrame) throw new Error('only on the Frame');
    console.log(`in Steam as ${await addLauncher()}`);
  },
  'remove-from-steam': () => removeLauncher(),
  async remove(id) { await uninstall(id); },
};

if (!commands[command]) { console.log(usage); process.exit(command ? 2 : 0); }
try { await commands[command](...args); } catch (e) { console.error(`itch-frame: ${e.message}`); process.exit(1); }
