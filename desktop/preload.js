// Same bridge name the Android app uses, so the CRM's "Server link badlein" menu works here too.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('YG', {
  saveServer: (url) => ipcRenderer.invoke('yg:save-server', url),
  changeServer: () => ipcRenderer.send('yg:change-server'),
});
