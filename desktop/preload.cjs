'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gepettoDesktop', Object.freeze({
  getState: () => ipcRenderer.invoke('desktop:state'),
  saveCredentials: credentials => ipcRenderer.invoke('desktop:credentials', credentials),
  chooseModelDirectory: () => ipcRenderer.invoke('desktop:models'),
  chooseRuntimeDirectory: () => ipcRenderer.invoke('desktop:runtime'),
  chooseMigrationDirectory: () => ipcRenderer.invoke('desktop:migrate'),
}));
