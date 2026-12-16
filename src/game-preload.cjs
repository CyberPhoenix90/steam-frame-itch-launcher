// The only way out of full screen without a keyboard: hold View + Menu on the
// gamepad for a second. Runs isolated from the game's page.
const { ipcRenderer } = require('electron');
let since = 0;
setInterval(() => {
  const held = [...navigator.getGamepads()].some(pad => pad?.buttons[8]?.pressed && pad.buttons[9]?.pressed);
  if (!held) since = 0;
  else if (!since) since = Date.now();
  else if (Date.now() - since > 1000) { since = 0; ipcRenderer.send('leave-fullscreen'); }
}, 200);
