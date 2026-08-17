const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  session,
} = require('electron')
const { spawn } = require('node:child_process')
const { createConnection } = require('node:net')
const { appendFileSync, createWriteStream, existsSync, mkdirSync } = require('node:fs')
const { request } = require('node:http')
const { join } = require('node:path')
const { DshRuntimeManager, quoteForLog } = require('./runtime-manager.cjs')
const { autoUpdater } = require('electron-updater')

const HOST = '127.0.0.1'
const FIRST_PORT = 3080
const LAST_PORT = 3099
const STARTUP_TIMEOUT_MS = 15 * 60 * 1000

let mainWindow
let dshProcess
let ownsDshProcess = false
let dshPort
let startupInProgress
let startupCancelled = false
let dshUpdateInProgress = false
const runtimeManager = new DshRuntimeManager({ app })

function sendStartupStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('startup-status', status)
  }
}

function writeLauncherLog(value) {
  try {
    const message = quoteForLog(value instanceof Error ? value.stack || value.message : value)
    appendFileSync(runtimeManager.getLogPath('launcher.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch {
    // Logging must not prevent the recovery UI from appearing.
  }
}

function startupPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DeepSeek Harness</title>
  <style>
    :root { color-scheme: dark; font-family: "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111827; color: #f9fafb; }
    main { width: min(620px, calc(100vw - 64px)); padding: 36px; border: 1px solid #374151; border-radius: 16px; background: #1f2937; box-shadow: 0 20px 60px #0006; }
    h1 { margin: 0 0 12px; font-size: 24px; }
    #phase { color: #93c5fd; font-size: 16px; }
    #detail { min-height: 100px; max-height: 190px; overflow: auto; margin: 20px 0; padding: 14px; white-space: pre-wrap; background: #111827; border-radius: 8px; color: #d1d5db; font: 12px Consolas, monospace; }
    .bar { height: 6px; border-radius: 999px; background: #374151; overflow: hidden; }
    .bar::after { content: ""; display: block; width: 38%; height: 100%; background: #60a5fa; animation: move 1.2s infinite ease-in-out; }
    @keyframes move { 0% { transform: translateX(-110%); } 100% { transform: translateX(290%); } }
    .actions { display: flex; gap: 10px; justify-content: flex-end; }
    button { padding: 9px 16px; border: 0; border-radius: 8px; color: #fff; background: #2563eb; cursor: pointer; }
    button.secondary { background: #4b5563; }
    [hidden] { display: none; }
  </style>
</head>
<body>
  <main>
    <h1>DeepSeek Harness</h1>
    <div id="phase">正在准备…</div>
    <div id="detail">首次启动需要从 npm 安装官方 dsh，可能需要几分钟。</div>
    <div class="bar" id="progress"></div>
    <div class="actions" id="actions" hidden>
      <button class="secondary" id="logs">打开日志</button>
      <button id="retry">重试</button>
      <button class="secondary" id="cancel">退出</button>
    </div>
  </main>
  <script>
    const phase = document.querySelector('#phase')
    const detail = document.querySelector('#detail')
    const actions = document.querySelector('#actions')
    const progress = document.querySelector('#progress')
    const setStatus = ({ phase: nextPhase, message, error }) => {
      phase.textContent = error ? '启动失败' : (nextPhase || '正在准备…')
      if (message) detail.textContent = message
      if (error) { detail.textContent = error; actions.hidden = false; progress.hidden = true }
    }
    window.dshDesktop.onStartupStatus(setStatus)
    document.querySelector('#retry').onclick = async () => { actions.hidden = true; progress.hidden = false; await window.dshDesktop.retry() }
    document.querySelector('#cancel').onclick = () => window.dshDesktop.cancel()
    document.querySelector('#logs').onclick = () => window.dshDesktop.openLogs()
  </script>
</body>
</html>`
}

function portIsOpen(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: HOST, port })
    const finish = value => {
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(500, () => finish(false))
  })
}

async function choosePort() {
  const occupiedPorts = []
  for (let port = FIRST_PORT; port <= LAST_PORT; port += 1) {
    if (!await portIsOpen(port)) return { port, occupiedPorts }
    occupiedPorts.push(port)
  }
  throw new Error(`端口 ${FIRST_PORT}-${LAST_PORT} 均已被占用，请关闭其他本地服务后重试。`)
}

function requestWebPage(port) {
  return new Promise((resolve, reject) => {
    const requestHandle = request({ host: HOST, port, path: '/', method: 'GET', timeout: 1500 }, response => {
      response.resume()
      if ((response.statusCode ?? 500) >= 200 && (response.statusCode ?? 500) < 400) resolve()
      else reject(new Error(`dsh Web UI 返回 HTTP ${response.statusCode}`))
    })
    requestHandle.once('timeout', () => requestHandle.destroy(new Error('Web UI 请求超时')))
    requestHandle.once('error', reject)
    requestHandle.end()
  })
}

async function waitForWebPage(port, timeoutMs = STARTUP_TIMEOUT_MS) {
  const startedAt = Date.now()
  let lastError
  while (Date.now() - startedAt < timeoutMs) {
    if (startupCancelled) throw new Error('用户取消了启动')
    if (dshProcess && dshProcess.exitCode !== null) {
      throw new Error(`dsh 进程提前退出，退出码 ${dshProcess.exitCode}`)
    }
    try {
      await requestWebPage(port)
      return
    } catch (error) {
      lastError = error
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  throw new Error(`dsh 未在 ${Math.round(timeoutMs / 60000)} 分钟内启动 Web UI：${lastError?.message || '未知错误'}`)
}

function dshHome() {
  return process.env.DSH_HOME || join(app.getPath('home'), '.dsh')
}

function attachRedactedLog(source, path) {
  const destination = createWriteStream(path, { flags: 'a' })
  source.on('data', chunk => destination.write(quoteForLog(chunk.toString())))
  source.once('end', () => destination.end())
  return destination
}

function spawnDsh(state, port) {
  const tools = runtimeManager.runtimeTools()
  const entry = runtimeManager.dshEntry(state.activeVersion)
  if (!existsSync(entry)) throw new Error(`dsh 入口不存在：${entry}`)
  if (runtimeManager.packaged && !existsSync(tools.node)) {
    throw new Error(`内置 Node.js 不存在：${tools.node}`)
  }
  mkdirSync(dshHome(), { recursive: true })
  const env = { ...process.env, DSH_HOME: dshHome(), ELECTRON_RUN_AS_NODE: undefined }
  const logs = runtimeManager.logDirectory
  mkdirSync(logs, { recursive: true })

  dshProcess = spawn(tools.node, [entry, 'web', '--port', String(port)], {
    cwd: app.getPath('home'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  attachRedactedLog(dshProcess.stdout, join(logs, 'dsh.stdout.log'))
  attachRedactedLog(dshProcess.stderr, join(logs, 'dsh.stderr.log'))
  ownsDshProcess = true
  dshProcess.once('error', error => {
    writeLauncherLog(error)
    sendStartupStatus({ error: error.message })
  })
  dshProcess.once('exit', (code, signal) => {
    if (mainWindow && !mainWindow.isDestroyed() && code !== 0 && !startupCancelled) {
      mainWindow.webContents.send('dsh-exit', { code, signal })
    }
  })
}

async function startDsh() {
  startupCancelled = false
  sendStartupStatus({ phase: '检查环境', message: '正在检查内置 Node.js 和 dsh…' })
  if (!process.env.DSH_HOME && existsSync(join(app.getPath('home'), '.dsh'))) {
    sendStartupStatus({ phase: '配置提示', message: '当前使用默认 .dsh 配置目录；系统 dsh 与本 GUI 可能共享配置和会话。需要完全隔离时请设置独立 DSH_HOME。' })
  }
  const stateBeforeActivation = runtimeManager.readState()
  const state = runtimeManager.activatePending()
  const activatedPending = Boolean(
    stateBeforeActivation.pendingVersion
      && state.activeVersion === stateBeforeActivation.pendingVersion
      && state !== stateBeforeActivation,
  )
  try {
    const installedState = await runtimeManager.ensureInstalled({ onStatus: sendStartupStatus })
    sendStartupStatus({ phase: '启动 Web UI', message: `正在启动 dsh ${installedState.activeVersion}…` })
    const portSelection = await choosePort()
    dshPort = portSelection.port
    if (portSelection.occupiedPorts.length > 0) {
      sendStartupStatus({ phase: '端口调整', message: `端口 ${portSelection.occupiedPorts.join('、')} 已被占用，dsh 将使用 ${dshPort}。` })
    }
    spawnDsh(installedState, dshPort)
    await waitForWebPage(dshPort)
    runtimeManager.pruneUnusedVersions(installedState)
    sendStartupStatus({ phase: '启动完成', message: `dsh 已启动：http://${HOST}:${dshPort}` })
    return installedState
  } catch (error) {
    writeLauncherLog(error)
    stopDsh()
    if (activatedPending) {
      try {
        runtimeManager.rollback(runtimeManager.readState())
        sendStartupStatus({ phase: '回滚', message: '新版本启动失败，已恢复上一版 dsh。' })
      } catch {
        // Preserve the original startup error; the recovery error is in the log.
      }
    }
    throw error
  }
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
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedDshUrl(url)) return { action: 'allow' }
    void openExternalUrl(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('data:') || isAllowedDshUrl(url)) return
    event.preventDefault()
    void openExternalUrl(url)
  })
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => { mainWindow = undefined })
}

function isAllowedDshUrl(value) {
  try {
    const parsed = new URL(value)
    const localHost = parsed.hostname === HOST || parsed.hostname === 'localhost'
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
    return parsed.protocol === 'http:' && localHost && port >= FIRST_PORT && port <= LAST_PORT
  } catch {
    return false
  }
}

async function openExternalUrl(value) {
  if (!/^(https?:|mailto:)/i.test(value)) return
  try {
    await shell.openExternal(value)
  } catch (error) {
    writeLauncherLog(error)
  }
}

function restartApplication() {
  stopDsh()
  app.relaunch()
  app.exit(0)
}

async function restartDsh() {
  if (startupInProgress || !mainWindow || mainWindow.isDestroyed()) return
  startupInProgress = (async () => {
    await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(startupPage())}`)
    stopDsh()
    await new Promise(resolve => setTimeout(resolve, 300))
    const state = await startDsh()
    await mainWindow.loadURL(`http://${HOST}:${dshPort}`)
    return state
  })()
  try {
    await startupInProgress
  } catch (error) {
    writeLauncherLog(error)
    sendStartupStatus({ error: error.stack || error.message })
  } finally {
    startupInProgress = undefined
  }
}

async function rollbackDsh() {
  if (startupInProgress) return
  const state = runtimeManager.readState()
  if (!state.previousVersion) {
    await dialog.showMessageBox(mainWindow, { type: 'info', message: '当前没有可回退的 dsh 版本' })
    return
  }
  const choice = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['回退并重启', '取消'],
    defaultId: 1,
    cancelId: 1,
    message: `确认回退到 dsh ${state.previousVersion}？`,
    detail: `当前版本：${state.activeVersion}`,
  })
  if (choice.response !== 0) return
  try {
    runtimeManager.rollback(state)
    await restartDsh()
  } catch (error) {
    writeLauncherLog(error)
    await dialog.showErrorBox('回退 dsh 失败', error.stack || error.message)
  }
}

async function checkDshUpdate({ silentNoUpdate = false, force = true } = {}) {
  if (dshUpdateInProgress) return
  dshUpdateInProgress = true
  try {
    const result = await runtimeManager.checkForUpdate({ onStatus: sendStartupStatus, force })
    if (!result.updateAvailable) {
      if (!silentNoUpdate) await dialog.showMessageBox(mainWindow, { type: 'info', message: `当前 dsh 已是最新版本 ${result.state.activeVersion}` })
      return
    }
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['下载并稍后重启', '取消'],
      defaultId: 0,
      cancelId: 1,
      message: `发现 dsh 新版本 ${result.latest}`,
      detail: `当前版本：${result.state.activeVersion}\n下载完成后可以重启切换，失败时会保留当前版本。`,
    })
    if (choice.response !== 0) return
    await runtimeManager.downloadUpdate(result.latest, { onStatus: sendStartupStatus })
    const restart = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
      message: `dsh ${result.latest} 已下载`,
      detail: '重启后将切换到新版本。',
    })
    if (restart.response === 0) restartApplication()
  } catch (error) {
    writeLauncherLog(error)
    if (!silentNoUpdate) await dialog.showErrorBox('检查 dsh 更新失败', error.stack || error.message)
  } finally {
    dshUpdateInProgress = false
  }
}

function configureGuiUpdater() {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  if (process.env.DSH_ALLOW_UNSIGNED_UPDATES === '1') {
    autoUpdater.verifyUpdateCodeSignature = async () => null
  }
  autoUpdater.on('error', error => {
    writeLauncherLog(error)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('gui-update-error', error.message)
    }
  })
  autoUpdater.on('update-available', async info => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['下载更新', '取消'],
      defaultId: 0,
      cancelId: 1,
      message: `发现桌面端新版本 ${info.version}`,
      detail: '下载完成后可重启安装，当前 dsh 会继续运行。',
    })
    if (choice.response === 0) {
      void autoUpdater.downloadUpdate().catch(error => {
        writeLauncherLog(error)
        void dialog.showErrorBox('下载桌面端更新失败', error.stack || error.message)
      })
    }
  })
  autoUpdater.on('update-downloaded', async info => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
      message: `桌面端 ${info.version} 已下载`,
      detail: '重启后安装更新。',
    })
    if (choice.response === 0) {
      stopDsh()
      autoUpdater.quitAndInstall()
    }
  })
}

function configureMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'DeepSeek Harness',
      submenu: [
        { label: '检查 dsh 更新', click: () => void checkDshUpdate() },
        { label: '回退上一版本 dsh', click: () => void rollbackDsh() },
        { label: '重启 dsh', click: () => void restartDsh() },
        { label: '检查桌面端更新', click: () => void autoUpdater.checkForUpdates().catch(error => { writeLauncherLog(error); void dialog.showErrorBox('检查桌面端更新失败', error.message) }) },
        { type: 'separator' },
        { label: '打开日志目录', click: () => void shell.openPath(runtimeManager.logDirectory) },
        { role: 'quit' },
      ],
    },
  ]))
}

async function boot() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  configureMenu()
  configureGuiUpdater()
  createWindow()
  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(startupPage())}`)
  startupInProgress = startDsh()
  try {
    await startupInProgress
  } finally {
    startupInProgress = undefined
  }
  await mainWindow.loadURL(`http://${HOST}:${dshPort}`)
  if (app.isPackaged) {
    void checkDshUpdate({ silentNoUpdate: true, force: false })
    void autoUpdater.checkForUpdates().catch(() => {})
  }
}

function stopDsh() {
  if (!ownsDshProcess || !dshProcess || dshProcess.killed) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(dshProcess.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
  } else {
    dshProcess.kill('SIGTERM')
  }
  ownsDshProcess = false
}

ipcMain.handle('startup-retry', async () => {
  if (startupInProgress) return false
  startupInProgress = startDsh()
  try {
    await startupInProgress
    await mainWindow.loadURL(`http://${HOST}:${dshPort}`)
    return true
  } catch (error) {
    writeLauncherLog(error)
    sendStartupStatus({ error: error.stack || error.message })
    return false
  } finally {
    startupInProgress = undefined
  }
})
ipcMain.handle('startup-cancel', () => {
  startupCancelled = true
  runtimeManager.cancelActiveProcess()
  stopDsh()
  app.quit()
})
ipcMain.handle('startup-open-logs', () => shell.openPath(runtimeManager.logDirectory))

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  app.on('second-instance', () => mainWindow?.show())
  app.whenReady().then(() => boot().catch(error => {
    startupInProgress = undefined
    writeLauncherLog(error)
    sendStartupStatus({ error: error.stack || error.message })
  }))
  app.on('before-quit', () => {
    runtimeManager.cancelActiveProcess()
    stopDsh()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
