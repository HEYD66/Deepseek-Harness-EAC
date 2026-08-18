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
let dshUpdateStatus = { phase: 'idle', current: null, latest: null, updateAvailable: false }

function sendStartupStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('startup-status', status)
  }
}

function sendEnvironmentStatus(environment) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('environment-status', environment)
  }
}

function publishDshUpdateStatus(status) {
  dshUpdateStatus = { ...dshUpdateStatus, ...status }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('dsh-update-status', dshUpdateStatus)
  }
  return dshUpdateStatus
}

async function inspectEnvironment() {
  const environment = await runtimeManager.inspectEnvironment()
  sendEnvironmentStatus(environment)
  return environment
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
    :root { color-scheme: light; font-family: "Segoe UI", sans-serif; color: #17202a; background: #eef1f4; }
    * { box-sizing: border-box; letter-spacing: 0; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #eef1f4; color: #17202a; }
    main { width: min(760px, calc(100vw - 48px)); border: 1px solid #cfd6dd; border-radius: 8px; background: #fff; box-shadow: 0 18px 48px #17202a1f; overflow: hidden; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 28px 30px 24px; border-bottom: 1px solid #e3e7eb; }
    h1 { margin: 0 0 6px; font-size: 24px; font-weight: 650; }
    #summary { margin: 0; color: #5d6874; font-size: 14px; }
    .requirements { padding: 0 30px; }
    .requirement { min-height: 78px; display: grid; grid-template-columns: minmax(0, 1fr) 130px 112px; align-items: center; gap: 18px; border-bottom: 1px solid #e8ebee; }
    .requirement:last-child { border-bottom: 0; }
    .requirement-name { margin: 0 0 4px; font-size: 15px; font-weight: 650; }
    .requirement-detail { margin: 0; color: #66717d; font-size: 13px; }
    .status { font-size: 13px; font-weight: 600; }
    .status.ready { color: #147a4b; }
    .status.missing { color: #ad5b00; }
    .placeholder { padding: 32px 0; color: #66717d; }
    .progress-panel { padding: 22px 30px; border-top: 1px solid #e3e7eb; background: #f8fafb; }
    .progress-heading { display: flex; justify-content: space-between; gap: 16px; margin-bottom: 10px; font-size: 13px; font-weight: 650; }
    progress { display: block; width: 100%; height: 8px; accent-color: #1868db; }
    #progress-meta { min-height: 18px; margin-top: 8px; color: #66717d; font-size: 12px; }
    #progress-meta { font-variant-numeric: tabular-nums; }
    #error { margin: 0 30px 20px; padding: 12px 14px; border-left: 3px solid #c13b2a; background: #fff1ef; color: #8c261a; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
    footer { display: flex; justify-content: flex-end; gap: 10px; padding: 18px 30px; border-top: 1px solid #e3e7eb; }
    button { min-width: 104px; height: 38px; padding: 0 14px; border: 1px solid #1868db; border-radius: 6px; color: #fff; background: #1868db; font: 600 13px "Segoe UI", sans-serif; cursor: pointer; }
    button.secondary { border-color: #c5ccd3; color: #27313b; background: #fff; }
    button:disabled { border-color: #d7dce1; color: #8a949e; background: #eef1f4; cursor: default; }
    [hidden] { display: none; }
    @media (max-width: 680px) {
      main { width: calc(100vw - 24px); }
      header { align-items: flex-start; flex-direction: column; }
      .requirement { grid-template-columns: minmax(0, 1fr) 104px; padding: 14px 0; }
      .requirement .status { grid-column: 1; }
      .requirement button { grid-column: 2; grid-row: 1 / span 2; }
      footer { flex-wrap: wrap; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>DeepSeek Harness</h1>
        <p id="summary">正在检测运行环境…</p>
      </div>
      <button id="install-all" disabled>一键安装</button>
    </header>
    <section class="requirements" id="requirements" aria-live="polite">
      <div class="placeholder">正在检测 Node.js、npm 和 dsh…</div>
    </section>
    <section class="progress-panel" id="progress-panel" hidden>
      <div class="progress-heading"><span id="phase">准备安装</span><span id="progress-value">0%</span></div>
      <progress id="progress" max="100" value="0"></progress>
      <div id="progress-meta"></div>
    </section>
    <div id="error" role="alert" hidden></div>
    <footer>
      <button class="secondary" id="logs">打开日志</button>
      <button class="secondary" id="recheck">重新检测</button>
      <button id="retry" hidden>重试启动</button>
      <button class="secondary" id="cancel">退出</button>
    </footer>
  </main>
  <script>
    const requirements = document.querySelector('#requirements')
    const summary = document.querySelector('#summary')
    const installAll = document.querySelector('#install-all')
    const progressPanel = document.querySelector('#progress-panel')
    const progress = document.querySelector('#progress')
    const progressValue = document.querySelector('#progress-value')
    const progressMeta = document.querySelector('#progress-meta')
    const phase = document.querySelector('#phase')
    const errorBox = document.querySelector('#error')
    const retry = document.querySelector('#retry')
    let environment
    let busy = false

    const updateButtons = () => {
      const missing = environment?.requirements.filter(item => !item.installed) || []
      const runtimeDamaged = missing.some(item => !item.installable)
      installAll.disabled = busy || missing.length === 0 || runtimeDamaged
      document.querySelectorAll('[data-install]').forEach(button => {
        const item = environment?.requirements.find(candidate => candidate.id === button.dataset.install)
        button.disabled = busy || !item?.installable || item.installed
      })
    }

    const setBusy = value => {
      busy = value
      document.querySelector('#recheck').disabled = value
      updateButtons()
    }

    const renderEnvironment = nextEnvironment => {
      environment = nextEnvironment
      requirements.replaceChildren()
      for (const item of nextEnvironment.requirements) {
        const row = document.createElement('div')
        row.className = 'requirement'
        const identity = document.createElement('div')
        const name = document.createElement('p')
        name.className = 'requirement-name'
        name.textContent = item.name
        const itemDetail = document.createElement('p')
        itemDetail.className = 'requirement-detail'
        itemDetail.textContent = item.detail
        identity.append(name, itemDetail)
        const status = document.createElement('div')
        status.className = 'status ' + (item.installed ? 'ready' : 'missing')
        status.textContent = item.installed ? ('已安装 ' + (item.version || '')) : '未安装'
        const action = document.createElement('button')
        action.dataset.install = item.id
        action.textContent = item.installed ? '已安装' : (item.installable ? '安装' : '需重装桌面端')
        action.className = item.installed ? 'secondary' : ''
        action.onclick = () => installItem(item.id)
        row.append(identity, status, action)
        requirements.append(row)
      }
      const missing = nextEnvironment.requirements.filter(item => !item.installed)
      const runtimeDamaged = missing.some(item => !item.installable)
      summary.textContent = nextEnvironment.ready
        ? '环境检测通过，正在启动 dsh…'
        : (runtimeDamaged ? '内置运行时不完整，需要重新安装桌面端' : '请选择安装缺失项')
      updateButtons()
    }

    const setStatus = status => {
      progressPanel.hidden = false
      if (status.reset) {
        progressMeta.textContent = ''
      }
      if (status.phase) phase.textContent = status.phase
      if (Number.isFinite(status.progress)) {
        progress.value = Math.max(0, Math.min(100, status.progress))
        progressValue.textContent = progress.value + '%'
      }
      if (status.progressMeta !== undefined) progressMeta.textContent = status.progressMeta
      if (status.error) {
        errorBox.textContent = status.error
        errorBox.hidden = false
        retry.hidden = false
        setBusy(false)
      }
    }

    const installItem = async id => {
      errorBox.hidden = true
      retry.hidden = true
      progressPanel.hidden = false
      setBusy(true)
      try {
        const result = await window.dshDesktop.installEnvironment(id)
        if (result?.environment) renderEnvironment(result.environment)
        if (!result?.started) setBusy(false)
      } catch (error) {
        setStatus({ error: error.message || String(error) })
      }
    }

    window.dshDesktop.onStartupStatus(setStatus)
    window.dshDesktop.onEnvironmentStatus(renderEnvironment)
    installAll.onclick = () => installItem('all')
    document.querySelector('#recheck').onclick = async () => renderEnvironment(await window.dshDesktop.checkEnvironment())
    retry.onclick = async () => {
      errorBox.hidden = true
      retry.hidden = true
      setBusy(true)
      const started = await window.dshDesktop.retry()
      if (!started) setBusy(false)
    }
    document.querySelector('#cancel').onclick = () => window.dshDesktop.cancel()
    document.querySelector('#logs').onclick = () => window.dshDesktop.openLogs()
    void window.dshDesktop.checkEnvironment()
      .then(renderEnvironment)
      .catch(error => setStatus({ error: error.message || String(error) }))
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
  sendStartupStatus({ phase: '启动 dsh', progress: 100, message: '环境检测通过，正在启动 dsh…' })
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
    const installedState = runtimeManager.recoverState(state)
    if (!runtimeManager.activeVersionIsUsable(installedState)) {
      throw new Error('dsh 尚未安装，请先完成环境安装')
    }
    if (activatedPending) {
      sendStartupStatus({ phase: '切换版本', progress: 100, message: `已切换到 dsh ${installedState.activeVersion}` })
      await inspectEnvironment()
    }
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
    autoHideMenuBar: true,
    backgroundColor: '#111827',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.setMenuBarVisibility(false)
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
    const environment = await inspectEnvironment()
    if (!environment.ready) return null
    return launchDshAndLoad()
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
  if (dshUpdateInProgress) return dshUpdateStatus
  dshUpdateInProgress = true
  try {
    const state = runtimeManager.readState()
    if (!runtimeManager.activeVersionIsUsable(state)) {
      return publishDshUpdateStatus({ phase: 'unavailable', current: null, latest: null, updateAvailable: false })
    }
    publishDshUpdateStatus({ phase: 'checking', current: state.activeVersion, latest: null, updateAvailable: false, message: '正在查询官方 npm 版本信息' })
    const result = await runtimeManager.checkForUpdate({ onStatus: sendStartupStatus, force })
    publishDshUpdateStatus({
      phase: result.updateAvailable ? 'available' : 'current',
      current: result.state.activeVersion,
      latest: result.latest || result.state.activeVersion,
      updateAvailable: result.updateAvailable,
      message: result.updateAvailable ? `发现 dsh 新版本 ${result.latest}` : `当前 dsh 已是最新版本 ${result.state.activeVersion}`,
    })
    if (!result.updateAvailable) {
      if (!silentNoUpdate) await dialog.showMessageBox(mainWindow, { type: 'info', message: `当前 dsh 已是最新版本 ${result.state.activeVersion}` })
      return dshUpdateStatus
    }
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['下载并稍后重启', '取消'],
      defaultId: 0,
      cancelId: 1,
      message: `发现 dsh 新版本 ${result.latest}`,
      detail: `当前版本：${result.state.activeVersion}\n下载完成后可以重启切换，失败时会保留当前版本。`,
    })
    if (choice.response !== 0) return dshUpdateStatus
    publishDshUpdateStatus({
      phase: 'downloading',
      current: result.state.activeVersion,
      latest: result.latest,
      progress: 0,
      updateAvailable: true,
      message: `正在准备下载 dsh ${result.latest}`,
    })
    mainWindow?.setProgressBar(0)
    const reportDownloadStatus = status => {
      sendStartupStatus(status)
      const progress = Number.isFinite(status.progress) ? Math.max(0, Math.min(100, status.progress)) : null
      publishDshUpdateStatus({
        phase: 'downloading',
        progress,
        activityPhase: status.phase,
        message: status.progressMeta || status.message || `正在下载 dsh ${result.latest}`,
      })
      if (progress !== null && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setProgressBar(progress / 100)
      }
    }
    await runtimeManager.downloadUpdate(result.latest, { onStatus: reportDownloadStatus })
    publishDshUpdateStatus({ phase: 'ready', latest: result.latest, progress: 100, updateAvailable: true, message: '下载完成，重启后生效' })
    const restart = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
      message: `dsh ${result.latest} 已下载`,
      detail: '重启后将切换到新版本。',
    })
    if (restart.response === 0) restartApplication()
    return dshUpdateStatus
  } catch (error) {
    writeLauncherLog(error)
    publishDshUpdateStatus({ phase: 'error', message: error.message })
    if (!silentNoUpdate) await dialog.showErrorBox('检查 dsh 更新失败', error.stack || error.message)
    return dshUpdateStatus
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(-1)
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
  Menu.setApplicationMenu(null)
}

function showDesktopActionsMenu(event) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return
  Menu.buildFromTemplate([
    { label: '检查 dsh 更新', click: () => void checkDshUpdate() },
    { label: '回退上一版本 dsh', click: () => void rollbackDsh() },
    { label: '重启 dsh', click: () => void restartDsh() },
    { label: '检查桌面端更新', click: () => void autoUpdater.checkForUpdates().catch(error => { writeLauncherLog(error); void dialog.showErrorBox('检查桌面端更新失败', error.message) }) },
    { type: 'separator' },
    { label: '打开日志目录', click: () => void shell.openPath(runtimeManager.logDirectory) },
    { label: '退出', click: () => app.quit() },
  ]).popup({ window })
}

function scheduleUpdateChecks() {
  if (!app.isPackaged) return
  void checkDshUpdate({ silentNoUpdate: true, force: true })
  void autoUpdater.checkForUpdates().catch(() => {})
}

async function launchDshAndLoad() {
  const state = await startDsh()
  await mainWindow.loadURL(`http://${HOST}:${dshPort}`)
  scheduleUpdateChecks()
  return state
}

async function installEnvironment(target) {
  if (!['all', 'dsh'].includes(target)) {
    throw new Error(`不支持安装环境项：${target}`)
  }
  if (startupInProgress) {
    return { started: false, environment: await inspectEnvironment() }
  }

  startupInProgress = (async () => {
    let environment = await inspectEnvironment()
    const damagedRuntime = environment.requirements.find(item => !item.installed && !item.installable)
    if (damagedRuntime) {
      throw new Error(`${damagedRuntime.name} 文件缺失，请重新运行桌面端安装包进行修复`)
    }
    const dsh = environment.requirements.find(item => item.id === 'dsh')
    if (!dsh?.installed) {
      sendStartupStatus({ phase: '准备安装', progress: 5, reset: true, message: '正在准备 dsh 安装目录…' })
      await runtimeManager.ensureInstalled({ onStatus: sendStartupStatus })
    }
    environment = await inspectEnvironment()
    if (!environment.ready) throw new Error('环境安装完成，但重新检测未通过')
    await launchDshAndLoad()
    return { started: true, environment }
  })()

  try {
    return await startupInProgress
  } catch (error) {
    writeLauncherLog(error)
    const environment = await inspectEnvironment()
    sendStartupStatus({ error: error.message })
    return { started: false, environment, error: error.message }
  } finally {
    startupInProgress = undefined
  }
}

async function boot() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  configureMenu()
  configureGuiUpdater()
  createWindow()
  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(startupPage())}`)
  const environment = await inspectEnvironment()
  if (!environment.ready) {
    if (process.env.DSH_DESKTOP_TEST_AUTO_INSTALL === '1') {
      setTimeout(() => void installEnvironment('all'), 5000)
    }
    return
  }
  startupInProgress = launchDshAndLoad()
  try {
    await startupInProgress
  } finally {
    startupInProgress = undefined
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
  const environment = await inspectEnvironment()
  if (!environment.ready) return false
  startupInProgress = launchDshAndLoad()
  try {
    await startupInProgress
    return true
  } catch (error) {
    writeLauncherLog(error)
    sendStartupStatus({ error: error.stack || error.message })
    return false
  } finally {
    startupInProgress = undefined
  }
})
ipcMain.handle('environment-check', () => inspectEnvironment())
ipcMain.handle('environment-install', (_event, target) => installEnvironment(target))
ipcMain.handle('dsh-update-status', () => dshUpdateStatus)
ipcMain.handle('dsh-update-check', () => checkDshUpdate({ force: true }))
ipcMain.handle('desktop-refresh', event => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window && !window.isDestroyed()) void window.webContents.reloadIgnoringCache()
  return true
})
ipcMain.handle('desktop-actions-menu', showDesktopActionsMenu)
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
