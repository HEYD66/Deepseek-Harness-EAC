const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshDesktop', {
  version: '0.3.0',
  onStartupStatus(callback) {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('startup-status', listener)
    return () => ipcRenderer.removeListener('startup-status', listener)
  },
  onEnvironmentStatus(callback) {
    const listener = (_event, environment) => callback(environment)
    ipcRenderer.on('environment-status', listener)
    return () => ipcRenderer.removeListener('environment-status', listener)
  },
  checkEnvironment() {
    return ipcRenderer.invoke('environment-check')
  },
  installEnvironment(target) {
    return ipcRenderer.invoke('environment-install', target)
  },
  retry() {
    return ipcRenderer.invoke('startup-retry')
  },
  cancel() {
    return ipcRenderer.invoke('startup-cancel')
  },
  openLogs() {
    return ipcRenderer.invoke('startup-open-logs')
  },
})
