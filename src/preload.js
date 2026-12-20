'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const SNAPSHOT_CHANNEL = 'timer:snapshot';

const api = {
  getSnapshot: () => ipcRenderer.invoke('timer:get-snapshot'),

  addTime: (minutes) => ipcRenderer.invoke('timer:add-time', minutes),

  onSnapshot: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on(SNAPSHOT_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(SNAPSHOT_CHANNEL, listener);
    };
  },

  hideWindow: () => {
    ipcRenderer.send('window:hide');
  },

  test: {
    getTelemetry: () => ipcRenderer.invoke('test:get-telemetry'),
  },
};

contextBridge.exposeInMainWorld('dissonance', api);
