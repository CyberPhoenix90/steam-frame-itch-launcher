// Puts the launcher's name on the pictures in scripts/art/pictures, for Steam's library:
//   npx electron scripts/art/make.mjs
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const SHAPES = { capsule: [600, 900], header: [920, 430], hero: [1920, 620], logo: [640, 360] };
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  for (const [name, [width, height]] of Object.entries(SHAPES)) {
    const window = new BrowserWindow({ width, height, useContentSize: true, frame: false, transparent: true, show: false, webPreferences: { offscreen: true, webSecurity: false } });
    window.setContentSize(width, height);
    await window.loadFile(path.join(import.meta.dirname, 'art.html'), { hash: name });
    for (let i = 0; window.webContents.getTitle() !== 'ready'; i++) { if (i === 50) throw new Error(`${name} did not load`); await new Promise(r => setTimeout(r, 100)); }
    await new Promise(r => setTimeout(r, 400));
    const image = await window.webContents.capturePage({ x: 0, y: 0, width, height });
    fs.writeFileSync(path.join(import.meta.dirname, `../../assets/steam/${name}.png`), image.toPNG());
    console.log(name, image.getSize());
    window.destroy();
  }
  app.quit();
}).catch(e => { console.error(e); app.exit(1); });
app.on('window-all-closed', () => {});
