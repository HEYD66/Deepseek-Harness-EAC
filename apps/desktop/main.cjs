const {
  app,
  BrowserWindow,
  dialog,
  session,
} = require('electron')
const { spawn } = require('node:child_process')
const { createConnection } = require('node:net')
const { existsSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const PORT = 3080
const HOST = '127.0.0.1'

let mainWindow
let dshProcess
let ownsDshProcess = false

function runtimeRoot() {
  return app.isPackaged ? join(process.resourcesPath, 'runtime') : join(__dirname, '..', '..')
}

function nodeExecutable() {
  if (app.isPackaged) return join(runtimeRoot(), 'node.exe')
  return process.env.DSH_NODE_EXE || 'node.exe'
}

function dshEntry() {
  if (app.isPackaged) return join(runtimeRoot(), 'lib', 'bin.js')
  return join(runtimeRoot(), 'apps', 'cli', 'lib', 'bin.js')
}

function dshHome() {
  return process.env.DSH_HOME || join(app.getPath('home'), '.dsh')
}

function logDirectory() {
  const directory = app.getPath('logs')
  mkdirSync(directory, { recursive: true })
  return directory
}

function portIsOpen() {
  return new Promise((resolve) => {
    const socket = createConnection({ host: HOST, port: PORT })
    const finish = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(800, () => finish(false))
  })
}

function waitForPort(timeoutMs = 90000) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const poll = async () => {
      if (await portIsOpen()) return resolve()
      if (Date.now() - started >= timeoutMs) {
        return reject(new Error(`DeepSeek Harness did not open port ${PORT} within ${timeoutMs}ms`))
      }
      setTimeout(poll, 250)
    }
    void poll()
  })
}

function spawnDsh() {
  const root = runtimeRoot()
  const entry = dshEntry()
  const node = nodeExecutable()
  if (!existsSync(entry)) throw new Error(`Missing dsh runtime entry: ${entry}`)
  if (!existsSync(node) && node === 'node.exe') {
    throw new Error('Node.js was not found. Reinstall DeepSeek Harness or set DSH_NODE_EXE for development.')
  }

  const logs = logDirectory()
  const stdout = require('node:fs').createWriteStream(join(logs, 'dsh.stdout.log'), { flags: 'a' })
  const stderr = require('node:fs').createWriteStream(join(logs, 'dsh.stderr.log'), { flags: 'a' })
  const env = {
    ...process.env,
    DSH_HOME: dshHome(),
  }
  delete env.ELECTRON_RUN_AS_NODE

  dshProcess = spawn(node, [entry, 'web', '--port', String(PORT)], {
    cwd: app.getPath('home'),
    env,
    windowsHide: true,
    stdio: ['ignore', stdout, stderr],
  })
  ownsDshProcess = true
  dshProcess.once('error', (error) => {
    dialog.showErrorBox('DeepSeek Harness 启动失败', error.message)
  })
  dshProcess.once('exit', (code, signal) => {
    if (mainWindow && !mainWindow.isDestroyed() && code !== 0) {
      mainWindow.webContents.send('dsh-exit', { code, signal })
    }
  })
}

async function ensureDsh() {
  if (await portIsOpen()) return
  spawnDsh()
  await waitForPort()
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#111827',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })
}

async function boot() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  createWindow()
  await ensureDsh()
  await mainWindow.loadURL(`http://${HOST}:${PORT}`)
}

function stopDsh() {
  if (!ownsDshProcess || !dshProcess || dshProcess.killed) return
  if (process.platform === 'win32') {
    require('node:child_process').spawn('taskkill', ['/pid', String(dshProcess.pid), '/t', '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } else {
    dshProcess.kill('SIGTERM')
  }
  ownsDshProcess = false
}

app.whenReady().then(() => boot().catch((error) => {
  dialog.showErrorBox('DeepSeek Harness 启动失败', error.stack || error.message)
  app.quit()
}))

app.on('before-quit', stopDsh)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
