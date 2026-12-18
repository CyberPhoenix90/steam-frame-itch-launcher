import { artwork } from './artwork.js';
import { creature, hue, icon } from './pixels.js';

const $ = selector => document.querySelector(selector);
const act = (name, ...args) => window.launcher.do(name, ...args);

const RUNS = { web: 'Browser game', android: 'Android', windows: 'Windows', 'linux-x64': 'Linux', 'linux-arm64': 'Linux, made for ARM64' };
const kind = game => game.vr ? (game.kind === 'android' ? 'Quest VR' : 'VR') : RUNS[game.kind];

/** Where we are in our own pages: {page: 'library'|'game'|'discover'|'frame', id?}. */
let route = { page: 'library' }, state = null, filter = 'all', sought = '', drawn = '';

// --- building blocks ----------------------------------------------------------

function element(tag, properties = {}, ...children) {
  const { data, ...rest } = properties, node = Object.assign(document.createElement(tag), rest);
  if (data) Object.assign(node.dataset, data);
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}
const button = (text, onclick, className = '', more = {}) => element('button', { type: 'button', onclick, className, ...more }, text);
const go = (page, id) => { route = { page, id }; if (state) state.showing = 'home'; act('home'); render(); $('#page').scrollTo(0, 0); window.scrollTo(0, 0); };

/** A game's cover, or its creature while there is none. */
function picture(game) {
  const art = element('div', { className: 'art', data: { hue: hue(game.id) } }, creature(game.id));
  if (game.cover) {
    const image = element('img', { src: `cover://game/${game.id}`, alt: '', draggable: false });
    image.onload = () => art.classList.add('has-cover');
    image.onerror = () => image.remove();
    art.append(image);
  }
  return art;
}
const when = iso => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? `${days} days ago` : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
};
/** The same, inside a sentence. */
const ago = iso => when(iso).replace(/^(Today|Yesterday)$/, day => day.toLowerCase());
const size = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
const play = game => { go('game', game.id); act('play', game.id); };
const busy = game => ['loading', 'running'].includes(state.activity[game.id]?.state);

// --- the library ----------------------------------------------------------------

const FILTERS = { all: ['All', () => true], vr: ['VR', g => g.vr], flat: ['Flat', g => !g.vr && g.kind !== 'web'], web: ['Browser', g => g.kind === 'web'] };
const recent = games => [...games].sort((a, b) => (b.playedAt ?? b.installedAt).localeCompare(a.playedAt ?? a.installedAt));

function library() {
  const games = recent(state.games);
  if (!games.length) return [element('section', { className: 'welcome' },
    element('div', { className: 'art' }, element('img', { src: 'images/empty.webp', alt: '', draggable: false })),
    element('div', {}, element('h1', {}, 'Your library is empty'),
      element('p', {}, 'Find a game on itch.io and press its download button. It is installed for you and shows up here, ready to play.'),
      element('div', { className: 'actions' }, button('Find a game', () => go('discover'), 'primary'))))];

  const [first] = games, shown = Object.entries(FILTERS).filter(([, [, test]]) => games.some(test));
  if (!shown.some(([name]) => name === filter)) filter = 'all';
  return [
    element('section', { className: 'lead' },
      element('button', { className: 'cover', type: 'button', tabIndex: -1, ariaHidden: 'true', onclick: () => go('game', first.id) }, picture(first)),
      element('div', {},
        element('h1', {}, first.title),
        element('p', { className: 'kind' }, element('span', { className: first.vr ? 'vr' : '' }, kind(first)), first.playedAt ? `, played ${ago(first.playedAt)}` : `, added ${ago(first.installedAt)}`),
        element('div', { className: 'actions' },
          busy(first) ? button('Show', () => go('game', first.id), 'primary wide') : state.runtimes[first.kind].ok && button([icon('play'), 'Play'], () => play(first), 'primary wide'),
          button('Details', () => go('game', first.id))))),
    element('div', { className: 'heading' }, element('h2', {}, 'All games'),
      shown.length > 2 && element('div', { className: 'filters', role: 'group', ariaLabel: 'Show' }, ...shown.map(([name, [label]]) =>
        button(label, () => { filter = name; render(); }, '', { ariaPressed: String(filter === name) })))),
    element('ul', { className: 'grid' }, ...games.filter(FILTERS[filter][1]).map(tile)),
  ];
}

function tile(game) {
  const now = state.activity[game.id];
  return element('li', { className: 'tile' },
    element('div', { className: 'box' },
      element('button', { type: 'button', className: 'cover', data: { focus: game.id }, ariaLabel: `${game.title}, ${kind(game)}`, onclick: () => go('game', game.id), onfocus: () => glow(game), onmouseenter: () => glow(game) },
        picture(game),
        now && element('span', { className: `flag ${now.state}` }, now.state === 'failed' ? 'Did not start' : now.state === 'running' ? 'Running' : 'Starting')),
      !busy(game) && state.runtimes[game.kind].ok && button(icon('play'), () => play(game), 'quick', { ariaLabel: `Play ${game.title}`, title: 'Play' })),
    element('h3', {}, game.title), element('p', { className: game.vr ? 'vr' : '' }, kind(game)));
}

// --- a game's own page ----------------------------------------------------------

const blocks = () => element('div', { className: 'blocks', ariaHidden: 'true' }, ...Array.from({ length: 8 }, () => element('i')));
function progress({ state: now, text, since, seen }) {
  if (now === 'failed') return element('div', { className: 'status failed', role: 'alert' }, element('strong', {}, seen ? 'It stopped' : 'It did not start'), element('p', {}, text ?? ''));
  if (now === 'running') return element('div', { className: 'status running', role: 'status' }, element('strong', {}, text ?? 'Running'));
  const clock = element('p', { className: 'clock', data: { since } });
  tick(clock);
  return element('div', { className: 'status loading', role: 'status' }, blocks(), element('strong', {}, text ?? 'Starting'), clock);
}
function tick(clock) {
  const seconds = Math.floor((Date.now() - clock.dataset.since) / 1000);
  clock.textContent = seconds < 3 ? '' : seconds < 25 ? `${seconds} seconds` : `${seconds} seconds. The first start can take a minute or more.`;
}
setInterval(() => document.querySelectorAll('.clock').forEach(tick), 1000);

function gamePage() {
  const game = state.games.find(g => g.id === route.id);
  if (!game) { route = { page: 'library' }; return library(); }
  const now = state.activity[game.id], runs = state.runtimes[game.kind], native = game.kind !== 'web';
  const fact = (name, value) => value && [element('dt', {}, name), element('dd', {}, value)];
  const bytes = element('dd', {}, '…');
  if (native || !game.online) act('size', game.id).then(({ value }) => { bytes.textContent = size(value ?? 0); });
  const remove = button('Remove', () => {
    if (remove.dataset.sure) { act('remove', game.id); return go('library'); }
    remove.dataset.sure = '1'; remove.textContent = native ? 'Delete it and its saves?' : 'Delete it?'; remove.classList.add('danger');
    setTimeout(() => { delete remove.dataset.sure; remove.textContent = 'Remove'; remove.classList.remove('danger'); }, 5000);
  });
  const main = busy(game) ? button(now.state === 'loading' ? 'Cancel' : 'Stop', () => act('stop', game.id), 'wide')
    : runs.ok ? button(now ? 'Try again' : [icon('play'), 'Play'], () => act('play', game.id), 'primary wide', { data: { focus: 'play' } })
      : button('Set up', () => go('frame'), 'primary wide');
  return [element('article', { className: 'game' },
    button([icon('back'), 'Library'], () => go('library'), 'back', { ariaLabel: 'Back to library' }),
    picture(game),
    element('div', { className: 'about' },
      element('p', { className: `kind ${game.vr ? 'vr' : ''}` }, kind(game)),
      element('h1', {}, game.title),
      now && progress(now),
      !now && !runs.ok && element('div', { className: 'status failed' }, element('strong', {}, 'Not ready yet'), element('p', {}, `${runs.via}.`)),
      element('div', { className: 'actions' }, main,
        game.kind === 'web' && now?.state === 'running' && button('Back to the game', () => act('resume')),
        game.url && button('Page on itch.io', () => act('store', game.url)), remove),
      game.warning && element('p', { className: 'hint' }, game.warning),
      element('dl', {},
        fact('Runs as', native ? `${RUNS[game.kind]}${!runs.ok ? '' : runs.via === 'native' ? ', directly' : `, with ${runs.via}`}` : game.online ? 'Browser game, played from itch.io' : 'Browser game, kept on this Frame'),
        !game.online && [element('dt', {}, 'Size'), bytes],
        fact('Added', when(game.installedAt)), fact('Last played', game.playedAt ? when(game.playedAt) : 'Never'),
        game.adapted?.length > 0 && fact('Adapted', `For the Frame: ${game.adapted.join(', ')}.`)),
      native && element('label', { className: 'switch' },
        element('input', { type: 'checkbox', checked: game.vr, disabled: busy(game), onchange: e => act('vr', game.id, e.target.checked) }),
        element('span', {}, element('strong', {}, 'This is a VR game'), element('small', {}, 'On for VR, off for a flat screen.')))))];
}

// --- finding games ----------------------------------------------------------------

const PLACES = [
  ['vr', 'lagoon', 'VR games', 'Windows, Linux and Quest builds'],
  ['quest', 'coral', 'Made for Quest', 'Standalone VR, mostly APK files'],
  ['browser', 'sun', 'Play in the browser', 'Nothing to download'],
  ['all', 'violet', 'All free games', 'Everything, most popular first'],
  ['new', 'lagoon', 'New releases', 'Fresh from the people who make them'],
  ['purchases', 'coral', 'Your itch.io library', 'What you bought or claimed. Needs you to sign in'],
];
function discover() {
  const input = element('input', { type: 'search', placeholder: 'Search itch.io', ariaLabel: 'Search itch.io', maxLength: 200, value: sought, oninput: () => { sought = input.value; }, data: { focus: 'search' } });
  return [element('h1', {}, 'Discover'),
    element('form', { className: 'search', onsubmit: e => { e.preventDefault(); if (input.value.trim()) act('search', input.value.trim()); } }, input, element('button', { type: 'submit', className: 'primary' }, 'Search')),
    element('ul', { className: 'places' }, ...PLACES.map(([place, color, title, text]) => element('li', {},
      element('button', { type: 'button', data: { hue: color }, onclick: () => act('store', place) }, element('img', { src: `images/place-${place}.webp`, alt: '', draggable: false }), element('span', {}, element('strong', {}, title), element('small', {}, text)))))),
    element('p', { className: 'hint' }, 'Pick the download for Windows, Linux or Android (an APK file); all of them run here. Downloads install themselves.')];
}

/** Shown in place of itch.io while it has nothing to show. */
function itchPage() {
  const { failed, covered } = state.store;
  if (failed) return [element('div', { className: 'waiting' }, element('h1', {}, 'itch.io did not open'),
    element('p', {}, /DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED/.test(failed) ? 'This Frame seems to be offline. Check its Wi-Fi.' : 'The site may be down for a moment. Your installed games still work.'),
    element('div', { className: 'actions' }, button('Try again', () => act('reload'), 'primary'), button('Go to library', () => go('library'))),
    element('p', { className: 'hint' }, failed))];
  return covered ? [element('div', { className: 'waiting', role: 'status' }, blocks(), element('p', {}, 'Opening itch.io'))] : [];
}

// --- the headset ------------------------------------------------------------------

const CAN = [['android', 'Android and Quest games'], ['windows', 'Windows games'], ['linux-x64', 'Linux games'], ['linux-arm64', 'Linux games for ARM64'], ['web', 'Browser games']];
function framePage() {
  const { name, version, arch, app, onFrame } = state.machine;
  return [element('h1', {}, 'This Frame'),
    state.steam === false && element('div', { className: 'status failed' }, element('strong', {}, 'Steam is not running'), element('p', {}, 'Games are started through Steam. Start it, then come back.')),
    element('ul', { className: 'runs' }, ...CAN.map(([k, title]) => {
      const { ok, via, missing } = state.runtimes[k];
      return element('li', { className: ok ? 'ok' : '' }, element('i', { ariaHidden: 'true' }), element('strong', {}, title), element('span', {}, via === 'native' ? 'Run directly' : via[0].toUpperCase() + via.slice(1)),
        missing?.length > 0 && button('Install', () => act('installTools', k), 'primary'));
    })),
    element('dl', {}, element('dt', {}, 'Launcher'), element('dd', {}, app), element('dt', {}, 'System'), element('dd', {}, `${name} ${version} (${arch})`),
      element('dt', {}, 'Games'), element('dd', {}, String(state.games.length))),
    element('p', { className: 'hint' }, `An unofficial launcher, not made by itch.io or Valve.${onFrame ? ' It lives in your home folder and system updates leave it alone.' : ''}`)];
}

// --- putting it together -------------------------------------------------------------

/** The soft light behind the page comes from the cover in view. */
let lit = null;
function glow(game) {
  const id = game?.cover ? game.id : null;
  if (id === lit) return;
  lit = id;
  const old = [...$('#glow').children];
  if (id) $('#glow').append(element('img', { src: `cover://game/${id}`, alt: '', onload() { this.classList.add('on'); }, onerror() { this.remove(); } }));
  old.forEach(image => { image.classList.remove('on'); setTimeout(() => image.remove(), 900); });
}

function render() {
  if (!state) return;
  const page = state.showing === 'store' ? 'itch' : route.page;
  // Drawn again only when something on it changed: covers keep moving and the focus stays.
  const key = JSON.stringify([route, filter, state.games, state.activity, state.runtimes, page === 'frame' && [state.machine, state.steam], page === 'itch' && [state.store.failed, state.store.covered]]);
  if (key !== drawn) {
    drawn = key;
    const focused = document.activeElement?.dataset?.focus;
    const content = { library, game: gamePage, discover, itch: itchPage, frame: framePage }[page]();
    $('#page').replaceChildren(...content.filter(Boolean));
    $('#page').className = page;
    if (focused) document.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    glow(page === 'game' ? state.games.find(g => g.id === route.id) : page === 'library' ? recent(state.games)[0] : null);
  }
  const { showing, playing, store } = state, at = showing === 'store' ? 'itch' : showing === 'game' ? 'game' : route.page === 'game' ? 'library' : route.page;
  for (const tab of document.querySelectorAll('[data-page]')) if (tab.tagName === 'BUTTON') tab.setAttribute('aria-current', String(tab.dataset.page === at));
  const gameTab = $('nav [data-page=game]');
  gameTab.hidden = !playing; gameTab.textContent = playing?.title ?? '';
  $('#tools').replaceChildren(...(showing === 'store' ? [button([icon('back'), 'Back'], () => act('back'), '', { disabled: !store.back }), button('Reload', () => act('reload')), ...(store.game ? [button('Add browser game', () => act('addWebGame'), 'primary')] : [])]
    : showing === 'game' ? [button('Full screen', () => act('fullscreen')), button('Close game', () => act('closeGame'), 'primary')] : []));
  $('#bar').classList.toggle('over', showing !== 'home');
  $('#bar').classList.toggle('loading', showing === 'store' && store.loading && !store.covered);
}

const drawing = new Set();
/** Gives a game its pictures in Steam, once it is there. */
async function paint() {
  for (const game of state.games) {
    if (!game.appid || !game.cover || game.artwork === game.appid || drawing.has(game.appid)) continue;
    drawing.add(game.appid);
    const pictures = await artwork(game.id).catch(() => null);
    if (pictures) await act('artwork', game.id, pictures);
  }
}

let hide;
function notice({ text, level }) {
  const box = $('#notice');
  box.hidden = false; box.className = level; box.querySelector('p').textContent = text;
  clearTimeout(hide);
  if (level !== 'error') hide = setTimeout(() => { box.hidden = true; }, 7000);
}
$('#notice button').onclick = () => { $('#notice').hidden = true; };

function showDownloads(list) {
  const box = $('#downloads');
  if (list.length !== box.children.length) box.replaceChildren(...list.map(() => element('div', { className: 'download' }, element('span'), element('b'), element('progress', { max: 1 }), button('Cancel', () => {}))));
  list.forEach(({ id, name, received, total, installing }, i) => {
    const [label, amount, bar, cancel] = box.children[i].children;
    label.textContent = name;
    amount.textContent = installing ? 'Installing' : total ? `${Math.floor(received / total * 100)}%` : size(received);
    if (installing || !total) bar.removeAttribute('value'); else bar.value = received / total;
    cancel.hidden = installing; cancel.onclick = () => act('cancelDownload', id);
  });
}

const PAGES = { library: () => go('library'), discover: () => go('discover'), frame: () => go('frame'), itch: () => act('store', 'home'), game: () => act('resume') };
for (const tab of document.querySelectorAll('button[data-page]')) tab.onclick = PAGES[tab.dataset.page];
new ResizeObserver(([entry]) => act('bar', entry.borderBoxSize[0].blockSize)).observe($('#bar'));

addEventListener('scroll', () => $('#bar').classList.toggle('scrolled', scrollY > 8), { passive: true });

/** The arrow keys go to the nearest control in that direction, as a controller's do. */
addEventListener('keydown', event => {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (event.key === 'Escape' && route.page === 'game') return go('library');
  if (!way || event.target.matches('input[type=search]')) return;
  const all = [...document.querySelectorAll('button, input')].filter(e => e.offsetParent && !e.disabled && e.tabIndex >= 0);
  const middle = e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const from = all.includes(document.activeElement) ? middle(document.activeElement) : [0, 0];
  const best = all.filter(e => e !== document.activeElement).map(e => {
    const [x, y] = middle(e), dx = x - from[0], dy = y - from[1], ahead = dx * way[0] + dy * way[1], aside = Math.abs(dx * way[1]) + Math.abs(dy * way[0]);
    return { e, cost: ahead > 8 ? ahead + aside * 2.5 : Infinity };
  }).sort((a, b) => a.cost - b.cost)[0];
  if (best && best.cost < Infinity) { event.preventDefault(); best.e.focus(); best.e.scrollIntoView({ block: 'nearest' }); }
});

const update = next => { state = next; render(); paint(); };
window.launcher.on('state', update);
window.launcher.on('notice', notice);
window.launcher.on('downloads', showDownloads);
window.launcher.on('open', id => { route = { page: 'game', id }; render(); window.scrollTo(0, 0); });
update((await act('state')).value);
