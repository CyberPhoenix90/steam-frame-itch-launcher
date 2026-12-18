// Pictures made of squares: a few icons, and a small creature for every game without a cover.
function draw(rows, className) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${rows[0].length} ${rows.length}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', rows.flatMap((row, y) => [...row.matchAll(/#+/g)].map(m => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)).join(''));
  svg.append(path);
  return svg;
}

const ICONS = {
  back: ['...#...', '..##...', '.##....', '#######', '.##....', '..##...', '...#...'],
  play: ['##....', '###...', '####..', '#####.', '######', '#####.', '####..', '###...', '##....'],
};
export const icon = name => draw(ICONS[name], 'icon');

export function hash(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}
/** The same little creature every time for the same game. */
export function creature(id) {
  let seed = hash(id) || 1;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };
  const rows = Array.from({ length: 9 }, (_, y) => {
    const half = Array.from({ length: 5 }, (_, x) => random() < (x < 1 || y < 1 || y > 7 ? 0.28 : 0.66) ? '#' : '.');
    return [...half, ...half.slice(0, 4).reverse()].join('');
  }).map(r => r.split(''));
  for (const y of [3]) for (const [x, on] of [[2, '.'], [6, '.'], [3, '#'], [5, '#'], [4, '#'], [1, '#'], [7, '#']]) rows[y][x] = on; // eyes
  return draw(rows.map(r => r.join('')), 'creature');
}
export const hue = id => ['coral', 'sun', 'lagoon', 'violet'][(hash(id) >>> 9) % 4];
