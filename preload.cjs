const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('proxy', {
  state: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  copy: () => ipcRenderer.invoke('copy'),
  onState: callback => ipcRenderer.on('state', (_, state) => callback(state))
})
