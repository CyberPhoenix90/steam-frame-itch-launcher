const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('launcher', {
  do: (name, ...args) => ipcRenderer.invoke('action', name, ...args),
  on: (channel, listener) => {
    if (['state', 'notice', 'downloads', 'open'].includes(channel)) ipcRenderer.on(channel, (_event, data) => listener(data));
  },
});
