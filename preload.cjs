const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('proxy', {
  appUpdate: action => ipcRenderer.invoke('app-update', action),
  logs: (errors, before) => ipcRenderer.invoke('logs', errors, before),
  usage: (period, model, page) => ipcRenderer.invoke('usage', period, model, page),
  state: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  copy: () => ipcRenderer.invoke('copy'),
  service: enabled => ipcRenderer.invoke('service', enabled),
  port: port => ipcRenderer.invoke('port', port),
  startup: enabled => ipcRenderer.invoke('startup', enabled),
  onState: callback => ipcRenderer.on('state', (_, state) => callback(state))
})
