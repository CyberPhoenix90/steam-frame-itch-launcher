// Installed games: one folder with the files and one JSON record each.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { adaptApk } from './apk-adapt.js';
import { inspectApk } from './apk.js';
import { classifyFile, findTargets, walk } from './detect.js';
import { extract } from './extract.js';
import { coversDir, gamesDir, kindOrder, recordsDir } from './platform.js';

const recordFile = id => path.join(recordsDir, `${id}.json`);
const slug = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

/** The id of a game: the same when it is installed again, different from any other game's. Also the name of its folder. */
function idFor(title, kind, url) {
  const base = `itch_${slug(title) || createHash('sha256').update(title).digest('hex').slice(0, 8)}_${kind.replace('-', '_')}`;
  const games = list();
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}_${n}`, taken = games.find(g => g.id === id);
    if (!taken || taken.url === (url ?? null)) return id;
  }
}

export function list() {
  if (!fs.existsSync(recordsDir)) return [];
  return fs.readdirSync(recordsDir).filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(fs.readFileSync(path.join(recordsDir, f), 'utf8')))
    .sort((a, b) => b.installedAt.localeCompare(a.installedAt));
}

export function get(id) {
  const game = list().find(g => g.id === id);
  if (!game) throw new Error(`${id} is not installed`);
  return game;
}

export function save(game) {
  fs.mkdirSync(recordsDir, { recursive: true });
  const file = recordFile(game.id);
  fs.writeFileSync(file + '.tmp', JSON.stringify(game, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  return game;
}

const OBB = /^(?:main|patch)\.\d+\.(.+)\.obb$/i;

/**
 * Lays an Android game out as Lepton wants it: one APK at the top, expansion files in obb/ beside it.
 * Everything else that came with it is dropped.
 */
function arrangeApk(content, apkPath) {
  const arranged = `${content}-android`, expansions = walk(content).filter(f => /\.obb$/i.test(f));
  fs.mkdirSync(arranged);
  fs.renameSync(path.join(content, apkPath), path.join(arranged, 'game.apk'));
  if (expansions.length) fs.mkdirSync(path.join(arranged, 'obb'));
  for (const file of expansions) fs.renameSync(path.join(content, file), path.join(arranged, 'obb', path.basename(file)));
  return arranged;
}

/** Lepton gives an app a flat panel only when this marker is there; a VR game must not have it. */
function markFlat(directory, flat) {
  const marker = path.join(directory, 'lepton-show-flatscreen');
  if (flat) fs.writeFileSync(marker, ''); else fs.rmSync(marker, { force: true });
}

/** Marks a game as VR or flat. */
export function setVr(id, vr) {
  const game = get(id);
  if (game.kind === 'android') markFlat(game.directory, !vr);
  return fitScreen(save({ ...game, vr, vrChosen: true }));
}

/** Lets a flat Android game fill the screen. Games from older versions of the launcher may still need it. */
export function fitScreen(game) {
  if (game.kind !== 'android' || game.vr || game.fits) return game;
  const done = adaptApk(path.join(game.directory, game.target), { flat: true });
  return save({ ...game, fits: true, adapted: [...new Set([...game.adapted ?? [], ...done])] });
}

/** What a game that is installed again keeps: Steam files its saves under its app id. */
function kept(id) {
  try { const { appid, playedAt, vrChosen, vr } = get(id); return { appid, playedAt, ...(vrChosen ? { vrChosen, vr } : {}) }; } catch { return {}; }
}

/** The bytes a game takes up. */
export function sizeOf(game) {
  if (!game.directory || !fs.existsSync(game.directory)) return 0;
  return walk(game.directory).reduce((sum, file) => sum + fs.statSync(path.join(game.directory, file)).size, 0);
}

/** Adds expansion files that were downloaded apart from their APK to the installed game. */
function attachExpansions(files) {
  let game;
  for (const { file, name } of files) {
    const wanted = OBB.exec(name)?.[1];
    game = list().find(g => g.kind === 'android' && g.package === wanted);
    if (!game) throw new Error(`${name} is extra data for an Android game that is not installed yet; install its APK first`);
    const folder = path.join(game.directory, 'obb');
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(file, path.join(folder, name));
  }
  return game;
}

/**
 * Installs a downloaded file. The file itself is left alone.
 * @param {string} file
 * @param {{title?:string, url?:string, cover?:string, upload?:string}} [source]
 */
export async function installFile(file, source = {}) {
  const given = path.basename(source.upload || file);
  if (OBB.test(given)) return attachExpansions([{ file, name: given }]);
  const what = classifyFile(file);
  if (what === 'unknown') throw new Error('this file is not a game the launcher knows how to run');
  fs.mkdirSync(gamesDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(gamesDir, '.installing-'));
  try {
    let content = path.join(staging, 'content'), details = {};
    if (what === 'archive') await extract(file, content);
    else {
      fs.mkdirSync(content);
      const name = what === 'apk' ? 'game.apk' : what === 'html' ? 'index.html' : path.basename(source.upload || file).replace(/[^A-Za-z0-9._-]/g, '_');
      fs.copyFileSync(file, path.join(content, name));
      if (what === 'program') fs.chmodSync(path.join(content, name), 0o755);
    }
    const targets = findTargets(content, kindOrder);
    if (!targets.length) {
      const expansions = walk(content).map(f => ({ file: path.join(content, f), name: path.basename(f) })).filter(f => OBB.test(f.name));
      if (expansions.length) return attachExpansions(expansions);
      throw new Error('nothing in this download can be started on the Frame');
    }
    const target = targets[0];
    if (target.kind.startsWith('linux')) fs.chmodSync(path.join(content, target.path), 0o755);
    if (target.kind === 'android') {
      // A download may hold one APK per headset; take the first that can run here.
      const apks = targets.filter(t => t.kind === 'android').map(t => ({ ...t, apk: inspectApk(path.join(content, t.path)) }));
      const { apk, path: apkPath } = apks.find(a => !a.apk.problems.length) ?? apks[0];
      if (apk.problems.length) throw new Error(`this Android app ${apk.problems.join(' and ')}`);
      content = arrangeApk(content, apkPath);
      markFlat(content, !apk.vr);
      Object.assign(target, { path: 'game.apk', vr: apk.vr });
      targets.length = 1;
      targets[0] = target;
      details = { package: apk.package, warning: apk.warning, adapted: adaptApk(path.join(content, 'game.apk')) };
    }
    const title = source.title || path.basename(file).replace(/\.[^.]+$/, '');
    const id = idFor(title, target.kind, source.url);
    const directory = path.join(gamesDir, id), before = kept(id);
    if (target.kind === 'android' && before.vrChosen) markFlat(content, !before.vr);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.renameSync(content, directory);
    return fitScreen(save({
      id, title, kind: target.kind, target: target.path, directory, vr: target.vr, ...details,
      targets: targets.slice(0, 20).map(({ kind, path }) => ({ kind, path })),
      url: source.url ?? null, cover: source.cover ?? null, upload: source.upload ?? path.basename(file),
      installedAt: new Date().toISOString(), ...before,
    }));
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

/** Records a browser game that is played from itch's own servers. */
export function installOnline({ title, url, cover, embed }) {
  const { protocol, hostname } = new URL(embed);
  if (protocol !== 'https:' || !/(^|\.)(itch\.zone|itch\.io|hwcdn\.net|ssl\.hwcdn\.net)$/.test(hostname)) throw new Error('not an itch.io browser game');
  return save({
    id: idFor(title, 'web', url), title, kind: 'web', online: embed, directory: null, target: null, vr: false,
    targets: [], url, cover: cover ?? null, upload: 'played online', installedAt: new Date().toISOString(), ...kept(idFor(title, 'web', url)),
  });
}

export function remove(id) {
  const game = get(id);
  if (game.directory && path.dirname(game.directory) === gamesDir) fs.rmSync(game.directory, { recursive: true, force: true });
  fs.rmSync(recordFile(id), { force: true });
  fs.rmSync(path.join(coversDir, id), { force: true });
  return game;
}
