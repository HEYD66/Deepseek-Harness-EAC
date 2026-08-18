const { contextBridge, ipcRenderer } = require('electron')

const TOOLBAR_ID = 'dsh-desktop-toolbar'
const TOOLBAR_HEIGHT = 40
let updateStatus = { phase: 'idle', current: null, latest: null }

function updateLabel(status) {
  if (status.phase === 'checking') return '正在检查 dsh'
  if (status.phase === 'downloading') {
    const progress = Number.isFinite(status.progress) ? ` ${Math.round(status.progress)}%` : ''
    const phase = status.activityPhase ? ` · ${status.activityPhase}` : ''
    return `下载 dsh ${status.latest}${progress}${phase}`
  }
  if (status.phase === 'available') return `dsh ${status.latest} 可更新`
  if (status.phase === 'ready') return `dsh ${status.latest} 待重启`
  if (status.phase === 'current') return `dsh ${status.current} 已最新`
  if (status.phase === 'error') return 'dsh 更新检查失败'
  if (status.phase === 'unavailable') return '安装 dsh 后检查更新'
  return status.current ? `dsh ${status.current}` : '检查 dsh 更新'
}

function renderUpdateStatus(status) {
  updateStatus = status || updateStatus
  const button = document.querySelector(`#${TOOLBAR_ID} [data-action="update"]`)
  if (!button) return
  button.textContent = updateLabel(updateStatus)
  button.disabled = ['checking', 'downloading', 'unavailable'].includes(updateStatus.phase)
  button.dataset.state = updateStatus.phase
  button.title = updateStatus.message || '检查 dsh 更新'
}

function toolbarButton(action, label, title, className = '') {
  const button = document.createElement('button')
  button.type = 'button'
  button.dataset.action = action
  button.className = className
  button.textContent = label
  button.title = title
  button.setAttribute('aria-label', title)
  return button
}

function installToolbar() {
  if (!document.body || document.getElementById(TOOLBAR_ID)) return

  const style = document.createElement('style')
  style.id = `${TOOLBAR_ID}-style`
  style.textContent = `
    html { height: 100%; }
    body { box-sizing: border-box !important; height: 100vh !important; min-height: 100vh !important; padding-top: ${TOOLBAR_HEIGHT}px !important; }
    body > #root, body > #app { height: 100% !important; max-height: 100% !important; }
    #${TOOLBAR_ID} {
      position: fixed; inset: 0 0 auto 0; z-index: 2147483647; height: ${TOOLBAR_HEIGHT}px;
      display: flex; align-items: center; justify-content: flex-end; gap: 6px; padding: 0 10px;
      border-bottom: 1px solid #dfe3e8; background: #f8f9fa; color: #20262d;
      font: 12px "Segoe UI", sans-serif; box-shadow: 0 1px 2px #17202a0d;
    }
    #${TOOLBAR_ID} button {
      width: auto; min-width: 32px; height: 30px; margin: 0; padding: 0 10px;
      border: 1px solid transparent; border-radius: 4px; background: transparent; color: #303841;
      font: 600 12px "Segoe UI", sans-serif; line-height: 28px; cursor: pointer;
    }
    #${TOOLBAR_ID} button:hover:not(:disabled) { border-color: #c8d0d8; background: #fff; }
    #${TOOLBAR_ID} button:focus-visible { outline: 2px solid #1868db; outline-offset: 1px; }
    #${TOOLBAR_ID} button:disabled { color: #8a949e; cursor: default; }
    #${TOOLBAR_ID} button.icon { width: 32px; padding: 0; font-size: 19px; font-weight: 400; }
    #${TOOLBAR_ID} button[data-state="available"] { border-color: #e1a85b; background: #fff8ec; color: #9b5200; }
    #${TOOLBAR_ID} button[data-state="downloading"] { border-color: #76a5d5; background: #eef6ff; color: #155b9b; }
    #${TOOLBAR_ID} button[data-state="error"] { color: #a12f23; }
  `

  const toolbar = document.createElement('div')
  toolbar.id = TOOLBAR_ID
  toolbar.setAttribute('role', 'toolbar')
  toolbar.setAttribute('aria-label', '桌面端工具栏')
  const update = toolbarButton('update', updateLabel(updateStatus), '检查 dsh 更新')
  const refresh = toolbarButton('refresh', '↻', '刷新界面', 'icon')
  const more = toolbarButton('more', '⋯', '更多操作', 'icon')
  update.addEventListener('click', async () => {
    renderUpdateStatus({ ...updateStatus, phase: 'checking', message: '正在查询官方 npm 版本信息' })
    const result = await ipcRenderer.invoke('dsh-update-check')
    if (result) renderUpdateStatus(result)
  })
  refresh.addEventListener('click', () => ipcRenderer.invoke('desktop-refresh'))
  more.addEventListener('click', () => ipcRenderer.invoke('desktop-actions-menu'))
  toolbar.append(update, refresh, more)
  document.head.append(style)
  document.body.append(toolbar)
  renderUpdateStatus(updateStatus)
  void ipcRenderer.invoke('dsh-update-status').then(renderUpdateStatus)
}

ipcRenderer.on('dsh-update-status', (_event, status) => renderUpdateStatus(status))
window.addEventListener('DOMContentLoaded', installToolbar, { once: true })

contextBridge.exposeInMainWorld('dshDesktop', {
  version: '0.3.2',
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
