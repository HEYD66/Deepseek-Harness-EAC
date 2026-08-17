const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshDesktop', {
  version: '0.2.0',
  onStartupStatus(callback) {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('startup-status', listener)
    return () => ipcRenderer.removeListener('startup-status', listener)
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
