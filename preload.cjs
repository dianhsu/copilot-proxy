const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('proxy', {
  state: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  copy: () => ipcRenderer.invoke('copy'),
  service: enabled => ipcRenderer.invoke('service', enabled),
  port: port => ipcRenderer.invoke('port', port),
  startup: enabled => ipcRenderer.invoke('startup', enabled),
  onState: callback => ipcRenderer.on('state', (_, state) => callback(state))
})
