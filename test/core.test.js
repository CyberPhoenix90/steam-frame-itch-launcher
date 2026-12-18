import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'itch-frame-test-'));
process.env.ITCH_FRAME_DATA = path.join(temp, 'data');
process.env.ITCH_FRAME_STEAM_LOGS = path.join(temp, 'logs');
fs.mkdirSync(process.env.ITCH_FRAME_STEAM_LOGS);
process.env.ITCH_FRAME_XR_LOADER = path.join(temp, 'standard-loader.so');
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));
const { adaptApk, withFullScreen, withoutClipboardCheck, withStartScreen } = await import('../src/core/apk-adapt.js');
const { findTargets, classifyFile } = await import('../src/core/detect.js');
const { parseBinaryXml, startScreen } = await import('../src/core/apk.js');
const { extract } = await import('../src/core/extract.js');
const { gamePage } = await import('../src/core/itch.js');
const library = await import('../src/core/library.js');
const { explain, watchStart } = await import('../src/core/watch.js');
const { listZip, readZipEntry } = await import('../src/core/zip.js');
const { serve } = await import('../src/core/webserver.js');

const folder = files => {
  const root = fs.mkdtempSync(path.join(temp, 'game-'));
  for (const [name, data] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), data); }
  return root;
};
function elf(machine, { type = 2, interpreter = false } = {}) {
  const b = Buffer.alloc(256);
  b.writeUInt32BE(0x7f454c46, 0); b[4] = 2; b[5] = 1;
  b.writeUInt16LE(type, 16); b.writeUInt16LE(machine, 18); b.writeBigUInt64LE(64n, 32); b.writeUInt16LE(56, 54); b.writeUInt16LE(1, 56);
  b.writeUInt32LE(interpreter ? 3 : 1, 64);
  return b;
}
function pe(machine, dll = false) {
  const b = Buffer.alloc(256);
  b.write('MZ'); b.writeUInt32LE(128, 60); b.write('PE\0\0', 128); b.writeUInt16LE(machine, 132); b.writeUInt16LE(dll ? 0x2000 : 2, 150);
  return b;
}

test('the main program is picked over helpers, libraries and bundled html', () => {
  const unity = folder({ 'Game.exe': pe(0x8664), 'UnityCrashHandler64.exe': pe(0x8664), 'UnityPlayer.dll': pe(0x8664, true), 'Game_Data/Plugins/openxr_loader.dll': pe(0x8664, true) });
  assert.deepEqual(findTargets(unity)[0], { kind: 'windows', path: 'Game.exe', size: 256, vr: true });
  const electron = folder({ 'app/polytrack': elf(0xb7, { type: 3, interpreter: true }), 'app/chrome-sandbox': elf(0xb7), 'app/libffmpeg.so': elf(0xb7, { type: 3 }), 'app/resources/index.html': '<html>' });
  assert.deepEqual(findTargets(electron).map(t => t.path)[0], 'app/polytrack');
  assert.equal(findTargets(electron)[0].kind, 'linux-arm64');
  const web = folder({ 'index.html': '<html>', 'sub/index.html': '<html>' });
  assert.equal(findTargets(web)[0].path, 'index.html');
  assert.equal(findTargets(folder({ 'readme.txt': 'hi', 'old': elf(0x28) })).length, 0);
});

test('files are recognised by content', () => {
  const root = folder({ 'game.zip': pe(0x8664), 'notes': 'text', 'page': '<!DOCTYPE html><p>' });
  assert.equal(classifyFile(path.join(root, 'game.zip')), 'program');
  assert.equal(classifyFile(path.join(root, 'notes')), 'unknown');
  assert.equal(classifyFile(path.join(root, 'page')), 'html');
});

test('an archive with a link that leaves its folder is refused', async () => {
  const root = folder({ 'a/file': 'x' });
  fs.symlinkSync('../../../../etc', path.join(root, 'a/out'));
  execFileSync('tar', ['-czf', path.join(root, 'bad.tgz'), '-C', path.join(root, 'a'), '.']);
  await assert.rejects(extract(path.join(root, 'bad.tgz'), path.join(root, 'unpacked')), /leaves its folder/);
});

test('installing and removing a game', async () => {
  const root = folder({ 'in/My Game/run me': elf(0x3e) });
  execFileSync('tar', ['-czf', path.join(root, 'g.tgz'), '-C', path.join(root, 'in'), '.']);
  const game = await library.installFile(path.join(root, 'g.tgz'), { title: 'Été: 2 "X"' });
  assert.equal(game.id, 'itch_ete_2_x_linux_x64');
  assert.ok(fs.statSync(path.join(game.directory, game.target)).mode & 0o100);
  const same = await library.installFile(path.join(root, 'g.tgz'), { title: 'Été: 2 "X"' });
  const other = await library.installFile(path.join(root, 'g.tgz'), { title: 'Été: 2 "X"', url: 'https://b.itch.io/x' });
  assert.deepEqual([same.id, other.id], [game.id, `${game.id}_2`]);
  const [a, b] = [await library.installFile(path.join(root, 'g.tgz'), { title: '東方' }), await library.installFile(path.join(root, 'g.tgz'), { title: '西方' })];
  assert.notEqual(a.id, b.id);
  for (const { id } of [other, a, b]) library.remove(id);
  library.remove(game.id);
  assert.equal(fs.existsSync(game.directory), false);
  assert.equal(library.list().length, 0);
});

test('online games must come from itch', () => {
  assert.throws(() => library.installOnline({ title: 'x', url: '', embed: 'https://itch.zone.example.com/a' }), /not an itch/);
});

test('game pages are told from other itch addresses', () => {
  assert.equal(gamePage('https://kodub.itch.io/polytrack/download/abc?x=1'), 'https://kodub.itch.io/polytrack');
  for (const other of ['https://itch.io/games', 'https://kodub.itch.io/', 'http://a.itch.io/b', 'https://a.itch.io.evil.com/b', 'nonsense']) assert.equal(gamePage(other), null);
});

test('the web server stays inside the game and isolates the page', async () => {
  const root = folder({ 'g/index.html': 'hello', 'g/b.wasm.br': 'x', 'secret': 'no' });
  fs.symlinkSync('../secret', path.join(root, 'g/link'));
  const { url, close } = await serve(path.join(root, 'g'), 'index.html', 0);
  const get = (route, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: new URL(url).port, path: route, headers }, r => {
    let body = ''; r.on('data', d => { body += d; }).on('end', () => resolve({ status: r.statusCode, headers: r.headers, body }));
  }).on('error', reject));
  try {
    const page = await get('/');
    assert.equal(page.body, 'hello');
    assert.equal(page.headers['cross-origin-embedder-policy'], 'credentialless');
    assert.equal((await get('/link')).status, 403);
    assert.equal((await get('/%2e%2e/secret')).status, 404);
    assert.equal((await get('/', { host: 'evil.example' })).status, 403);
    assert.deepEqual([(await get('/index.html', { range: 'bytes=1-2' })).body, (await get('/b.wasm.br')).headers['content-encoding']], ['el', 'br']);
  } finally { close(); }
});

test('a start is followed through the logs of Steam and SteamVR', async () => {
  const logs = process.env.ITCH_FRAME_STEAM_LOGS, add = (file, text) => fs.appendFileSync(path.join(logs, file), text);
  const run = (game, appid, options = {}) => {
    const seen = [];
    const { cancel, finished } = watchStart({ id: 'g', ...game }, appid, c => seen.push(c), { interval: 10, alive: () => true, ...options });
    return { seen, cancel, finished };
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const begin = id => add('steam_output.log', `Adding process 5 for gameID ${id}\n`), end = id => add('steam_output.log', `Game Recording - game stopped [gameid=${id}]\n`);
  const ID = Object.fromEntries([42, 7].map(id => [id, String(id * 2 ** 32 + 0x02000000)]));
  const states = r => r.seen.map(c => `${c.state}${c.vr ? ' vr' : ''}`);

  add('vrserver.txt', 'StartSceneApplicationTransitionFromProcess( 5, /a, steam.app.42)\n'); // an earlier start
  const vr = run({ kind: 'android', vr: true }, 42), other = run({ kind: 'windows', vr: false }, 7, { patience: 200 });
  begin(ID[42]);
  add('steam_output.log', 'Installing /x/game.apk...\n');
  await wait(60);
  assert.deepEqual([states(vr), vr.seen[0].text], [['loading'], 'Installing it into Android']);
  add('vrserver.txt', 'x [Info] - StartSceneApplicationTransition');
  await wait(40);
  add('vrserver.txt', 'FromProcess( 5, /a/b (c), d/game, steam.app.42)\n');
  await wait(60);
  end(ID[42]);
  await Promise.all([vr.finished, other.finished]);
  assert.deepEqual([states(vr), states(other)], [['loading', 'running vr', 'ended'], ['failed']]);

  const flat = run({ kind: 'windows', vr: false }, 7);
  begin(ID[7]); add('vrwebhelper_systemui.txt', '| [Overlays] Created: valve.steam.desktopgame.7\n'); await wait(60); end(ID[7]);
  await flat.finished;
  assert.deepEqual(states(flat), ['running', 'ended']);

  const broken = run({ kind: 'linux-x64', vr: false }, 7);
  begin(ID[7]); add('steam_output.log', './game: error while loading shared libraries: libfoo.so.1: cannot open\n'); end(ID[7]);
  await broken.finished;
  assert.deepEqual([states(broken), broken.seen[0].text], [['failed'], 'It needs the library libfoo.so.1, which is missing.']);

  const crashed = run({ kind: 'android', vr: true }, 42), saved = path.join(logs, 'lepton-logcats/steamlaunch-42');
  begin(ID[42]); fs.mkdirSync(saved, { recursive: true });
  fs.writeFileSync(path.join(saved, 'logcat-crash.log'), '12-16 11:31:37.195  1  1 E AndroidRuntime: Process: a, PID: 1\n12-16 11:31:37.195  1  1 E AndroidRuntime: java.lang.RuntimeException: x\n12-16 11:31:37.195  1  1 E AndroidRuntime: Caused by: java.lang.NullPointerException: no clipboard\n');
  end(ID[42]);
  await crashed.finished;
  assert.equal(crashed.seen.at(-1).text, 'It crashed: java.lang.NullPointerException: no clipboard');

  const turnedDown = run({ kind: 'linux-arm64', vr: false }, 7);
  add('console_log.txt', '[2026-12-16 13:19:44] GameAction [AppID 7, ActionID 28] : LaunchApp failed with AppError_51 with ""\n');
  await turnedDown.finished;
  assert.match(turnedDown.seen[0].text, /^Steam refused to start it \(AppError 51\)/);

  const unwanted = run({ kind: 'linux-x64', vr: false }, 7), gone = run({ kind: 'linux-x64', vr: false }, 7, { alive: () => false });
  begin(ID[7]); unwanted.cancel(); await gone.finished; end(ID[7]); await unwanted.finished;
  assert.deepEqual([states(unwanted), states(gone)], [['ended'], ['failed']]);
});

test('an early end is explained from what the game printed', () => {
  assert.match(explain(['Failure [INSTALL_FAILED_OLDER_SDK: Failed parse]']), /newer Android/);
  assert.match(explain(['wine: err:module:import_dll Library XINPUT9.dll (which is needed by L"x") not found']), /XINPUT9\.dll/);
  assert.match(explain(['ERROR: ld.so: object x cannot be preloaded: ignored.', 'all fine']), /without saying why/);
  assert.match(explain(['\x1b[38;5;196mCould not open the save file\x1b[0m', 'bye']), /last problem it reported: Could not open the save file/);
});

/** Binary Android XML from [name, attributes, ...children]. */
function binaryXml(root) {
  const strings = ['name'], index = t => { if (!strings.includes(t)) strings.push(t); return strings.indexOf(t); };
  const u32 = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };
  const uri = index('http://schemas.android.com/apk/res/android');
  const write = ([name, attributes, ...children]) => {
    const list = Object.entries(attributes).map(([k, v]) => u32(-1, index(k), index(v), 0x03000008, index(v)));
    return Buffer.concat([u32(0x00100102, 36 + list.length * 20, 1, -1, -1, index(name), 0x00140014, list.length, 0), ...list, ...children.map(write), u32(0x00100103, 24, 1, -1, -1, index(name))]);
  };
  const nodes = write(root), texts = strings.map(t => Buffer.concat([Buffer.from([t.length, t.length]), Buffer.from(t + '\0')]));
  const data = Buffer.concat(texts), padded = Buffer.concat([data, Buffer.alloc(-data.length & 3)]);
  let at = 0;
  const offsets = u32(...texts.map(t => { const offset = at; at += t.length; return offset; }));
  const pool = Buffer.concat([u32(0x001c0001, 28 + offsets.length + padded.length, strings.length, 0, 0x100, 28 + offsets.length, 0), offsets, padded]);
  const body = Buffer.concat([pool, u32(0x00080180, 12, 0x01010003), u32(0x00100100, 24, 1, -1, -1, uri), nodes]);
  return Buffer.concat([u32(0x00080003, 8 + body.length), body]);
}
const filter = (...categories) => ['intent-filter', {}, ['action', { name: 'android.intent.action.MAIN' }], ...categories.map(name => ['category', { name }])];
const LAUNCHER = 'android.intent.category.LAUNCHER', INFO = 'android.intent.category.INFO';
const screen = (...categories) => ['activity', { name: 'a.Main' }, filter(...categories)];
function apk(name, { app = [screen(LAUNCHER)], files = [] } = {}) {
  const root = folder({ 'AndroidManifest.xml': binaryXml(['manifest', { package: name }, ['application', {}, ...app]]), ...Object.fromEntries(files.map(f => [f, 'x'])) });
  execFileSync('zip', ['-qr', 'out.apk', '.'], { cwd: root });
  return fs.readFileSync(path.join(root, 'out.apk'));
}

test('a Quest game is laid out for Lepton, with its expansion files', async () => {
  const root = folder({
    'in/Quest/My Game.apk': apk('com.a.game', { app: [screen(LAUNCHER, 'com.oculus.intent.category.VR')], files: ['lib/arm64-v8a/libopenxr_loader.so'] }),
    'in/Quest/com.a.game/main.1.com.a.game.obb': 'data', 'in/readme.txt': 'hi',
    'patch.1.com.a.game.obb': 'more', 'main.1.com.b.other.obb': 'x',
  });
  execFileSync('tar', ['-czf', path.join(root, 'quest.tgz'), '-C', path.join(root, 'in'), '.']);
  const game = await library.installFile(path.join(root, 'quest.tgz'), { title: 'Quest game' });
  assert.deepEqual([game.kind, game.target, game.vr, game.package, game.warning], ['android', 'game.apk', true, 'com.a.game', null]);
  assert.deepEqual(fs.readdirSync(game.directory).sort(), ['game.apk', 'obb']);
  assert.equal((await library.installFile(path.join(root, 'patch.1.com.a.game.obb'))).id, game.id);
  assert.deepEqual(fs.readdirSync(path.join(game.directory, 'obb')).sort(), ['main.1.com.a.game.obb', 'patch.1.com.a.game.obb']);
  await assert.rejects(library.installFile(path.join(root, 'main.1.com.b.other.obb')), /install its APK first/);
  const marker = path.join(game.directory, 'lepton-show-flatscreen');
  library.setVr(game.id, false); assert.ok(fs.existsSync(marker));
  library.setVr(game.id, true); assert.ok(!fs.existsSync(marker));
  library.remove(game.id);
});

test('old and flat Android apps are told apart', async () => {
  const root = folder({
    'old.apk': apk('com.old', { files: ['lib/arm64-v8a/libvrapi.so'] }), 'flat.apk': apk('com.flat'), 'none.apk': apk('com.none', { app: [] }), 'arm32.apk': apk('com.arm32', { files: ['lib/armeabi-v7a/libgame.so'] }),
  });
  const old = await library.installFile(path.join(root, 'old.apk')), flat = await library.installFile(path.join(root, 'flat.apk'));
  assert.ok(old.vr && /VrApi/.test(old.warning));
  assert.deepEqual([flat.vr, flat.warning, fs.existsSync(path.join(flat.directory, 'lepton-show-flatscreen'))], [false, null, true]);
  await assert.rejects(library.installFile(path.join(root, 'arm32.apk')), /no arm64 build/);
  await assert.rejects(library.installFile(path.join(root, 'none.apk')), /no screen to start with/);
  library.remove(old.id); library.remove(flat.id);
});

/** A dex file with two strings, one method of that name, and code that checks a value with it. */
function dex(message, method) {
  const b = Buffer.alloc(256), strings = [message, method];
  b.write('dex\n035\0'); b.writeUInt32LE(0x12345678, 40);
  b.writeUInt32LE(2, 56); b.writeUInt32LE(112, 60);                       // strings
  b.writeUInt32LE(1, 88); b.writeUInt32LE(120, 92); b.writeUInt32LE(1, 124); // one method, named by string 1
  b.writeUInt32LE(16, 104); b.writeUInt32LE(128, 108);                    // data: the code
  Buffer.from('1a0100007120000010000e0000000000', 'hex').copy(b, 128);    // const-string, invoke-static, return
  let at = 144;
  strings.forEach((t, i) => { b.writeUInt32LE(at, 112 + i * 4); b[at++] = t.length; at += b.write(`${t}\0`, at); });
  return b;
}

test('a game that insists on a clipboard is changed, others are not', () => {
  const message = 'null cannot be cast to non-null type android.content.ClipboardManager';
  const before = dex(message, 'checkNotNull'), after = withoutClipboardCheck(before);
  assert.equal(after.toString('hex', 128, 144), '1a0100000000000000000e0000000000');
  assert.notEqual(after.readUInt32LE(8), before.readUInt32LE(8));
  assert.equal(withoutClipboardCheck(after), null);
  assert.equal(withoutClipboardCheck(dex(message, 'somethingElse')), null);
  assert.equal(withoutClipboardCheck(dex('another message', 'checkNotNull')), null);
});

test('Meta\'s OpenXR loader is replaced and the APK is signed again', async () => {
  fs.writeFileSync(process.env.ITCH_FRAME_XR_LOADER, 'the standard loader');
  const loader = 'lib/arm64-v8a/libopenxr_loader.so', files = { 'assets/data': 'x'.repeat(3_000_000), 'META-INF/OLD.SF': 'old' };
  const make = text => { const root = folder({ 'AndroidManifest.xml': binaryXml(['manifest', { package: 'com.q' }, screen(LAUNCHER)]), [loader]: text, ...files }); execFileSync('zip', ['-qr', 'out.apk', '.'], { cwd: root }); return path.join(root, 'out.apk'); };
  const meta = make('.. com.oculus.systemdriver ..'), plain = make('a standard loader already'), untouched = fs.readFileSync(plain);
  assert.equal(adaptApk(meta).length, 1);
  execFileSync('unzip', ['-tq', meta]);
  const entries = listZip(meta), read = name => readZipEntry(meta, entries.find(e => e.name === name)).toString();
  assert.equal(read(loader), 'the standard loader');
  assert.equal(read('assets/data'), files['assets/data']);
  assert.ok(!entries.some(e => e.name === 'META-INF/OLD.SF'));
  assert.ok(fs.readFileSync(meta).includes('APK Sig Block 42'));
  assert.deepEqual(adaptApk(meta), []);
  assert.deepEqual(adaptApk(plain), []);
  assert.ok(fs.readFileSync(plain).equals(untouched));
});

test('the start screen is marked where Lepton looks for it', () => {
  const alias = ['activity-alias', { name: 'a.Alias', targetActivity: 'b.Game' }, filter(LAUNCHER)];
  const cases = { store: [['activity', { name: 'a.Splash' }], screen(INFO)], alias: [screen(INFO), ['activity', { name: 'b.Game' }], alias] };
  for (const [name, app] of Object.entries(cases)) {
    const before = binaryXml(['manifest', { package: 'x' }, ['application', {}, ...app]]), after = withStartScreen(before);
    const start = startScreen(parseBinaryXml(after));
    assert.deepEqual([start.ready, start.activity.attributes.name], [true, name === 'store' ? 'a.Main' : 'b.Game']);
    assert.equal(after.readUInt32LE(4), after.length);
    assert.equal(withStartScreen(after), null);
  }
  assert.equal(withStartScreen(binaryXml(['manifest', {}, ['application', {}, screen(LAUNCHER)]])), null);
});

test('a flat Android game says it fills the screen', () => {
  const app = own => binaryXml(['manifest', { package: 'x' }, ['application', { label: 'L' }, screen(LAUNCHER), ['activity', { name: 'a.Other', ...own }]]]);
  const said = xml => parseBinaryXml(xml).filter(e => 'resizeableActivity' in e.attributes).map(e => [e.name, e.attributes.resizeableActivity]);
  const after = withFullScreen(app({}));
  assert.deepEqual(said(after), [['application', 0]]);
  assert.equal(after.readUInt32LE(4), after.length);
  assert.equal(parseBinaryXml(after)[1].attributes.label, 'L');
  assert.equal(withFullScreen(after), null);
  assert.equal(startScreen(parseBinaryXml(withStartScreen(withFullScreen(binaryXml(['manifest', {}, ['application', {}, screen(INFO)]]))))).ready, true);
});
