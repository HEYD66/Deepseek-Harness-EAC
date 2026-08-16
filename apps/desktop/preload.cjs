const { contextBridge } = require('electron')

contextBridge.exposeInMainWorld('dshDesktop', {
  version: '0.1.0',
})
