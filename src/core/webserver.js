// Serves one installed browser game on loopback.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8',
};
const ENCODINGS = { gz: 'gzip', br: 'br' };

/** A port that stays the same for a game, because browser saves belong to the origin. */
export function portFor(id) {
  let hash = 2166136261;
  for (const byte of Buffer.from(id)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return 20000 + hash % 12000;
}

/** @returns {Promise<{url:string, close:()=>void}>} */
export async function serve(root, entry, port) {
  const real = fs.realpathSync(root);
  const server = http.createServer((request, response) => {
    const fail = code => { response.writeHead(code); response.end(); };
    // Another site pointing its name at 127.0.0.1 must not read the game's data.
    if (request.headers.host !== `127.0.0.1:${server.address().port}`) return fail(403);
    if (request.method !== 'GET' && request.method !== 'HEAD') return fail(405);
    let file, stat;
    try {
      file = fs.realpathSync(path.join(real, decodeURIComponent(new URL(request.url, 'http://x').pathname)));
      if (file !== real && !file.startsWith(real + path.sep)) return fail(403);
      stat = fs.statSync(file);
      if (stat.isDirectory()) { file = path.join(file, 'index.html'); stat = fs.statSync(file); }
    } catch { return fail(404); }
    const parts = path.basename(file).toLowerCase().split('.');
    const encoding = parts.length > 2 ? ENCODINGS[parts.at(-1)] : undefined;
    const headers = {
      'content-type': TYPES[encoding ? parts.at(-2) : parts.at(-1)] ?? 'application/octet-stream',
      // Threaded Godot and Unity builds need a cross-origin isolated page.
      'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless',
      'accept-ranges': 'bytes', 'cache-control': 'no-cache',
      ...(encoding && { 'content-encoding': encoding }),
    };
    let start = 0, end = stat.size - 1, code = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
      if (start > end) { response.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return response.end(); }
      code = 206;
      headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    response.writeHead(code, { ...headers, 'content-length': stat.size ? end - start + 1 : 0 });
    if (request.method === 'HEAD' || !stat.size) return response.end();
    fs.createReadStream(file, { start, end }).on('error', () => response.destroy()).pipe(response);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = entry.split('/').map(encodeURIComponent).join('/');
  return { url: `http://127.0.0.1:${server.address().port}/${address}`, close: () => { server.close(); server.closeAllConnections(); } };
}
