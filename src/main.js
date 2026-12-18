// The launcher window: our own pages, with itch.io or a browser game shown below the bar.
import { app, BrowserWindow, ipcMain, protocol, session, WebContentsView } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cover } from './core/covers.js';
import * as itch from './core/itch.js';
import { launch, putInSteam, uninstall } from './core/launch.js';
import * as library from './core/library.js';
import { dataRoot, describe, onFrame, runtimes } from './core/platform.js';
import { addLauncher } from './core/self.js';
import { installTool, setArtwork, steamRunning } from './core/steam.js';
import { portFor, serve } from './core/webserver.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The places on itch.io that our pages link to. */
const PLACES = {
  home: 'https://itch.io/',
  all: 'https://itch.io/games/free',
  vr: 'https://itch.io/games/free/tag-virtual-reality',
  quest: 'https://itch.io/games/free/tag-oculus-quest',
  browser: 'https://itch.io/games/free/platform-web',
  new: 'https://itch.io/games/newest/free',
  purchases: 'https://itch.io/my-purchases',
};

app.setPath('userData', path.join(dataRoot, 'browser'));
// The Frame's hardware video decoder driver has crashed its kernel; software decoding is enough here.
app.commandLine.appendSwitch('disable-accelerated-video-decode');
app.commandLine.appendSwitch('password-store', 'basic');
if (onFrame) app.commandLine.appendSwitch('ozone-platform', 'x11');
protocol.registerSchemesAsPrivileged([{ scheme: 'cover', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

/** @type {BrowserWindow} */ let window;
/** @type {WebContentsView|null} */ let store = null;
/** @type {{view:WebContentsView, close:()=>void, game:object}|null} */ let playing = null;
/** What fills the window: our own pages ('home'), itch.io ('store') or a browser game ('game'). */
let showing = 'home', fullscreen = false, bar = 76;
/** The itch.io view: the game page last seen, and whether the page in view has a browser game. */
let lastGamePage = null, hasWebGame = false;
/** Whether itch.io is loading, whether our own page stands in for it until it has something to show, and why it failed. */
let loading = false, covered = false, failed = null;
/** How each started game is doing: {state, text, since, seen, stop}. Failures stay until the next start. @type {Map<string, object>} */
const activity = new Map();
/** @type {Map<string, {name:string, received:number, total:number, installing:boolean, item:Electron.DownloadItem}>} */
const downloads = new Map();

const send = (channel, data) => { if (window && !window.isDestroyed()) window.webContents.send(channel, data); };
const notice = (text, level = 'info') => { console.log(`[${level}] ${text}`); send('notice', { text, level }); };
const state = () => ({
  machine: { ...describe(), app: app.getVersion() }, steam: onFrame ? steamRunning() : null, runtimes: runtimes(),
  games: library.list().map(({ directory, target, targets, online, ...game }) => ({ ...game, online: !!online })),
  showing, fullscreen, playing: playing && { id: playing.game.id, title: playing.game.title },
  store: { open: !!store, back: !!store?.webContents.navigationHistory.canGoBack(), game: hasWebGame, loading, covered, failed },
  activity: Object.fromEntries([...activity].map(([id, { state, text, since, seen }]) => [id, { state, text, since, seen }])),
});
const refresh = () => send('state', state());
const sendDownloads = () => send('downloads', [...downloads].map(([id, { name, received, total, installing }]) => ({ id, name, received, total, installing })));

function layout() {
  const [width, height] = window.getContentSize();
  const top = fullscreen ? 0 : bar;
  const bounds = { x: 0, y: top, width, height: height - top };
  for (const [view, name] of [[store, 'store'], [playing?.view, 'game']]) { view?.setBounds(bounds); view?.setVisible(showing === name && !(view === store && (covered || failed))); }
}
function show(what) {
  showing = what;
  if (what !== 'game') fullscreen = false;
  layout();
  (what === 'store' && !covered && !failed ? store : what === 'game' ? playing.view : window).webContents.focus();
  refresh();
}
/** Shows a game's own page. */
const open = id => { show('home'); send('open', id); };

// --- itch.io, as the user's own signed-in browser ---------------------------

function openStore(url) {
  const current = store && !loading && !failed && store.webContents.getURL() === url; // not asked for again
  if (!store) {
    store = new WebContentsView({ webPreferences: { partition: 'persist:itch', sandbox: true } });
    store.setBackgroundColor('#17131d');
    const contents = store.webContents;
    // With "itch" in the name, itch.io takes us for its own app and offers itch:// links instead of downloads.
    contents.setUserAgent(contents.getUserAgent().replace(/\S*itch\S*/i, `FrameLauncher/${app.getVersion()}`));
    contents.setWindowOpenHandler(({ url: target }) => {
      if (/^https:/.test(target)) contents.loadURL(target);
      // itch opens an empty window first and gives it an address later ("take me to the downloads" on
      // browser games). Refusing it breaks that script, so it gets a window nobody sees.
      else if (!target || target === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { show: false } };
      return { action: 'deny' };
    });
    contents.on('did-create-window', popup => {
      const close = () => { if (!popup.isDestroyed()) popup.destroy(); };
      // Stopped before it is sent, so that itch is asked for the page once.
      popup.webContents.on('will-navigate', event => {
        event.preventDefault();
        if (/^https:/.test(event.url)) contents.loadURL(event.url);
        setImmediate(close);
      });
      contents.once('did-navigate', close); // left unused
    });
    const change = values => {
      const stoodIn = covered || failed;
      ({ loading = loading, covered = covered, failed = failed } = values);
      if (stoodIn && !covered && !failed && showing === 'store') show('store'); else { layout(); refresh(); }
    };
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) change({ loading: true, covered: covered || !!failed, failed: null }); });
    contents.on('did-navigate', () => change({ covered: false }));
    contents.on('dom-ready', () => change({ loading: false }));
    contents.on('did-stop-loading', () => change({ loading: false, covered: false })); // also after a download, which leaves the page
    contents.on('did-navigate', (_e, target) => { lastGamePage = itch.gamePage(target) ?? lastGamePage; hasWebGame = false; refresh(); });
    contents.on('dom-ready', async () => {
      if (!itch.gamePage(contents.getURL())) return;
      hasWebGame = await contents.executeJavaScript(`!!document.querySelector('[data-iframe], iframe#game_drop, .html_embed_widget iframe')`).catch(() => false);
      refresh();
    });
    contents.on('did-fail-load', (_e, code, description, _url, main) => { if (main && code !== -3) change({ loading: false, failed: description }); });
    contents.session.on('will-download', (_e, item) => receive(item));
    window.contentView.addChildView(store);
  }
  if (!current) {
    covered ||= showing !== 'store'; // not the page from last time
    store.webContents.loadURL(url);
  } else if (url === PLACES.home) store.webContents.executeJavaScript('scrollTo(0, 0)').catch(() => {});
  show('store');
}

/** A download the user started on itch.io: keep it, then install it. */
function receive(item) {
  const name = item.getFilename(), file = itch.downloadPath(name), page = lastGamePage;
  item.setSavePath(file);
  const download = { name, received: 0, total: item.getTotalBytes(), installing: false, item };
  downloads.set(file, download);
  sendDownloads();
  let told = 0;
  item.on('updated', () => {
    if (Date.now() - told < 250) return;
    told = Date.now();
    Object.assign(download, { received: item.getReceivedBytes(), total: item.getTotalBytes() });
    sendDownloads();
  });
  item.once('done', async (_e, result) => {
    if (result !== 'completed') {
      downloads.delete(file); sendDownloads(); itch.discardDownload(file);
      if (result !== 'cancelled') notice(`The download of ${name} did not finish.`, 'error');
      return;
    }
    download.installing = true;
    sendDownloads();
    try {
      const info = page ? await itch.gameInfo(page).catch(() => null) : null;
      const game = await library.installFile(file, { title: info?.title, url: page, cover: info?.cover, upload: name });
      itch.discardDownload(file);
      await added(game);
    } catch (e) { notice(`${name} was downloaded but not installed: ${e.message}. The file is kept in ${file}`, 'error'); }
    downloads.delete(file);
    sendDownloads();
  });
}

/** After an install: the game goes into Steam's library too, and its page comes up. */
async function added(game) {
  console.log(`[installed] ${game.id}`);
  if (onFrame && game.kind !== 'web') await putInSteam(game).catch(e => console.log(`Not in Steam yet: ${e.message}`));
  // Not away from itch.io while another download is on its way, nor out of a running game.
  if (showing === 'game' || [...downloads.values()].some(d => !d.installing)) { notice(`${game.title} is in your library.`, 'success'); refresh(); } else open(game.id);
}

/** Adds the browser game on the page in view: an offline copy with an API key, else itch's own player. */
async function addWebGame() {
  if (!store) throw new Error('open a game page first');
  // Once a game runs the live page has no placeholder left, so read the page as itch sent it.
  const embed = await store.webContents.executeJavaScript(`(async () => {
    const parse = html => new DOMParser().parseFromString(html, 'text/html');
    const page = parse(await (await fetch(location.href)).text());
    const placeholder = page.querySelector('[data-iframe]');
    return (placeholder ? parse(placeholder.dataset.iframe) : page).querySelector('iframe#game_drop, .html_embed_widget iframe')?.src ?? null;
  })()`);
  const page = itch.gamePage(store.webContents.getURL());
  if (!embed || !page) throw new Error('this page has no browser game');
  const info = await itch.gameInfo(page);
  if (itch.apiKey()) {
    const upload = (await itch.uploads(info.id)).find(u => u.type === 'html');
    if (upload) {
      const file = await itch.downloadUpload(upload);
      try { return await library.installFile(file, { ...info, upload: upload.filename }); } finally { itch.discardDownload(file); }
    }
  }
  return library.installOnline({ title: info.title, url: page, cover: info.cover, embed });
}

// --- browser games ----------------------------------------------------------

function stopPlaying(change = { state: 'ended' }) {
  if (!playing) return;
  const { view, close, game } = playing;
  playing = null;
  window.contentView.removeChildView(view);
  view.webContents.close();
  close();
  track(game.id, change);
  open(game.id);
}

async function playWeb(game) {
  stopPlaying();
  const served = game.online ? { url: game.online, close() {} } : await serve(path.join(game.directory, path.dirname(game.target)), path.basename(game.target), portFor(game.id));
  const view = new WebContentsView({ webPreferences: { partition: `persist:game-${game.id}`, sandbox: true, preload: path.join(here, 'game-preload.cjs'), backgroundThrottling: false } });
  const contents = view.webContents, origin = new URL(served.url).origin;
  contents.session.setPermissionRequestHandler((_w, permission, done) => done(['fullscreen', 'pointerLock', 'keyboardLock'].includes(permission)));
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  contents.on('before-input-event', (_e, input) => { if (input.type === 'keyDown' && input.key === 'F11') setFullscreen(!fullscreen); });
  contents.on('console-message', ({ level, message }) => { if (level === 'error') console.log(`[${game.id}] ${message}`); });
  contents.on('render-process-gone', (_e, { reason }) => { if (playing?.view === view) stopPlaying({ state: 'failed', text: reason === 'oom' ? 'It ran out of memory.' : `It crashed (${reason}).` }); });
  contents.on('enter-html-full-screen', () => setFullscreen(true));
  contents.on('leave-html-full-screen', () => setFullscreen(false));
  playing = { view, close: served.close, game };
  window.contentView.addChildView(view);
  layout(); // out of sight until there is something to see; its page shows that it loads
  let refused = null;
  contents.on('did-navigate', (_e, _url, code) => { refused = code >= 400 ? `Its page answered with error ${code}.` : null; });
  contents.once('dom-ready', () => { if (playing?.view === view && !refused) { track(game.id, { state: 'running' }); show('game'); } });
  let failure = null;
  await contents.loadURL(served.url).catch(e => { failure = `It could not be loaded: ${e.code ?? e.message}.`; });
  // Once it is in view, a late failure is part of the game's own business.
  if (playing?.view === view && (refused || (failure && activity.get(game.id)?.state !== 'running'))) stopPlaying({ state: 'failed', text: refused ?? failure });
}
function setFullscreen(on) { fullscreen = on && showing === 'game'; layout(); refresh(); }

/** Notes how a started game is doing, and shows it on its page. */
function track(id, { state, text = null }) {
  if (state === 'ended') activity.delete(id);
  else activity.set(id, { since: Date.now(), ...activity.get(id), state, text, seen: state === 'running' || activity.get(id)?.seen });
  if (text || state === 'failed') console.log(`[${id}] ${state}: ${text}`);
  refresh();
}

// --- requests from our pages ------------------------------------------------

const actions = {
  state: () => { sendDownloads(); return state(); },
  home: () => show('home'),
  /** A place on itch.io: one of ours by name, or a game page. */
  store: where => openStore(PLACES[where] ?? itch.gamePage(String(where)) ?? PLACES.home),
  search: text => openStore(`https://itch.io/search?${new URLSearchParams({ q: String(text).slice(0, 200) })}`),
  back: () => store?.webContents.navigationHistory.goBack(),
  reload: () => store?.webContents.reload(),
  resume: () => { if (playing) show('game'); },
  closeGame: () => stopPlaying(),
  fullscreen: () => setFullscreen(true),
  /** The height of the bar, which grows with a message. */
  bar(height) { if (Number.isFinite(height)) { bar = Math.min(Math.max(Math.round(height), 40), 400); layout(); } },
  async addWebGame() { await added(await addWebGame()); },
  cancelDownload: id => downloads.get(id)?.item.cancel(),
  size: id => library.sizeOf(library.get(id)),
  async play(id) {
    const game = library.get(id);
    if (['loading', 'running'].includes(activity.get(id)?.state)) return;
    activity.set(id, { state: 'loading', text: null, since: Date.now() });
    library.save({ ...game, playedAt: new Date().toISOString() });
    refresh();
    try {
      if (game.directory && !existsSync(path.join(game.directory, game.target))) throw new Error('Its files are gone. Remove it and install it again.');
      if (game.kind === 'web') return await playWeb(game);
      const mine = activity.get(id);
      const { stop } = await launch(library.get(id), change => { if (activity.has(id)) track(id, change); });
      if (activity.get(id)?.state !== 'failed' && activity.has(id)) activity.get(id).stop = stop;
      if (mine.unwanted) await stop(); // cancelled before Steam had it
    } catch (e) { track(id, { state: 'failed', text: `${e.message[0].toUpperCase()}${e.message.slice(1)}${/[.!?]$/.test(e.message) ? '' : '.'}` }); }
  },
  async stop(id) {
    const game = library.get(id), now = activity.get(id);
    if (!now) return;
    if (game.kind === 'web') return playing?.game.id === id ? stopPlaying() : undefined;
    if (!now.stop) { now.unwanted = true; return track(id, { state: 'loading', text: 'Cancelling' }); }
    track(id, { state: now.state, text: 'Stopping' });
    await now.stop();
  },
  async remove(id) {
    if (playing?.game.id === id) stopPlaying();
    const game = await uninstall(id);
    activity.delete(id);
    if (game.kind === 'web') await session.fromPartition(`persist:game-${id}`).clearStorageData();
    refresh();
  },
  async vr(id, on) {
    const game = library.setVr(id, !!on);
    if (onFrame && game.appid) await putInSteam(game);
    refresh();
  },
  /** The pictures our page drew from a game's cover, for its entry in Steam. */
  async artwork(id, pictures) {
    const game = library.get(id);
    if (!onFrame || !game.appid || game.artwork === game.appid) return;
    for (const place of ['capsule', 'header', 'hero']) {
      const png = Buffer.from(String(pictures?.[place] ?? ''), 'base64');
      if (png.toString('hex', 0, 4) === '89504e47') await setArtwork(game.appid, place, png);
    }
    library.save({ ...library.get(id), artwork: game.appid });
  },
  async installTools(kind) { for (const tool of runtimes()[kind]?.missing ?? []) await installTool(tool); },
};

ipcMain.handle('action', async (event, name, ...args) => {
  if (event.senderFrame !== window.webContents.mainFrame || !Object.hasOwn(actions, name)) throw new Error('refused');
  try { return { value: await actions[name](...args) }; } catch (e) { notice(e.message, 'error'); return { error: e.message }; }
});

ipcMain.on('leave-fullscreen', event => { if (event.sender === playing?.view.webContents) setFullscreen(false); });

app.on('second-instance', () => window?.focus());
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  protocol.handle('cover', async request => {
    const found = await cover(new URL(request.url).pathname.slice(1)).catch(() => null);
    return found ? new Response(found.data, { headers: { 'content-type': found.type, 'access-control-allow-origin': '*' } }) : new Response(null, { status: 404 });
  });
  window = new BrowserWindow({
    width: 1280, height: 800, show: true, backgroundColor: '#17131d', title: 'itch.io launcher', autoHideMenuBar: true, fullscreen: onFrame,
    icon: path.join(here, '../assets/icon.png'),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true },
  });
  window.on('resize', layout);
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await window.loadFile(path.join(here, 'ui/index.html'));
  // An update may bring new pictures, and Steam's own way of adding us brings none.
  if (onFrame) addLauncher({ onlyIfThere: true }).catch(e => console.log(`Steam's entry was not refreshed: ${e.message}`));
  // For checks without a person at the screen.
  if (process.env.ITCH_FRAME_TEST) (await import(path.resolve(process.env.ITCH_FRAME_TEST))).default({ window, actions, receive, current: () => ({ store, playing, showing, downloads }) });
});
