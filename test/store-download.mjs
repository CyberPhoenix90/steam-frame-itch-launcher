// Walks itch.io's "No thanks, just take me to the downloads" step against an imitation of its page, so that
// checks never load itch.io itself. Needs a display and the built fixtures:
//   ITCH_FRAME_DATA=$(mktemp -d) ITCH_FRAME_TEST=test/store-download.mjs npx electron .
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { session, BrowserWindow } from 'electron';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const html = body => new Response('<!doctype html><title>t</title>' + body, { headers: { 'content-type': 'text/html' } });
globalThis.fetch = async u => { return new Response('{}', { status: 404 }); };
export default async ({ actions, current }) => {
  try {
    const seen = [];
    // Every https request of the itch view is answered here; nothing reaches the network.
    session.fromPartition('persist:itch').protocol.handle('https', req => {
      const u = new URL(req.url); seen.push(req.method + ' ' + u.pathname);
      if (u.pathname === '/game') return html('<a id=d href="">No thanks</a><script>d.onclick=()=>{const i=window.open();i.document.write("Loading...");setTimeout(()=>{i.document.title="Loading..."});fetch("/game/download_url",{method:"POST"}).then(r=>r.json()).then(r=>{i.location=r.url});return false}</script>');
      if (u.pathname === '/game/download_url') return Response.json({ url: 'https://dev.itch.io/game/download/key' });
      if (u.pathname === '/game/download/key') return html('<a id=f href="https://dev.itch.io/file">Download</a>');
      if (u.pathname === '/file') return new Response(fs.readFileSync('dist/fixtures/vr-android.apk'), { headers: { 'content-type': 'application/vnd.android.package-archive', 'content-disposition': 'attachment; filename="Some.MetaQuest.apk"' } });
      return new Response('', { status: 404 });
    });
    await actions.store('https://dev.itch.io/game'); await sleep(1500);
    const c = current().store.webContents;
    await c.executeJavaScript('d.click()', true); await sleep(2000);
    assert.equal(c.getURL(), 'https://dev.itch.io/game/download/key');
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    await c.executeJavaScript('f.click()', true); await sleep(3000);
    assert.deepEqual(seen, ['GET /game', 'POST /game/download_url', 'GET /game/download/key', 'GET /file']);
    assert.equal(current().showing, 'home');
    console.log('PASS: the download was installed');
    process.exit(0);
  } catch (e) { console.log('FAIL:', e.message); process.exit(1); }
};
