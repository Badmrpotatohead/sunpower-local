'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('solarAPI', {
  getState: () => ipcRenderer.invoke('solar:get-state'),
  onState: (cb) => ipcRenderer.on('solar:state', (_, state) => cb(state)),
  openDashboard: () => ipcRenderer.send('solar:open-dashboard'),
  restartServer: () => ipcRenderer.invoke('solar:restart-server'),
  restartPoller: () => ipcRenderer.invoke('solar:restart-poller'),
  hidePopup: () => ipcRenderer.send('solar:hide-popup'),
  quit: () => ipcRenderer.send('solar:quit'),
});
