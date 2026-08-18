const {
  copyFileSync,
  createWriteStream,
  existsSync,
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { delimiter, join, dirname, resolve } = require('node:path')

const PACKAGE_NAME = '@deepseek-ai/dsh'
const VERSION_DIRECTORY_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function compareVersions(left, right) {
  const parse = value => {
    const [core, ...preReleaseParts] = value.split('-')
    return {
      core: core.split('.').map(part => Number.parseInt(part, 10)),
      preRelease: preReleaseParts.join('-').split('.').filter(Boolean),
    }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index]
  }
  if (a.preRelease.length === 0 && b.preRelease.length > 0) return 1
  if (a.preRelease.length > 0 && b.preRelease.length === 0) return -1
  for (let index = 0; index < Math.max(a.preRelease.length, b.preRelease.length); index += 1) {
    const leftPart = a.preRelease[index]
    const rightPart = b.preRelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null
    if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) return leftNumber - rightNumber
    if (leftNumber !== null && rightNumber === null) return -1
    if (leftNumber === null && rightNumber !== null) return 1
    if (leftPart !== rightPart) return leftPart.localeCompare(rightPart)
  }
  return 0
}

function quoteForLog(value) {
  return String(value)
    .replace(/((?:authorization|proxy-authorization))(?:["']?\s*[:=]\s*["']?)([^"'\r\n,}\]]+)/gi, '$1=<redacted>')
    .replace(/((?:api[_-]?key|token|password|secret))(?:["']?\s*[:=]\s*["']?)([^"'\s,}\]]+)/gi, '$1=<redacted>')
    .replace(/((?:set-)?cookie)\s*[:=]\s*[^\r\n]+/gi, '$1=<redacted>')
    .replace(/((?:_gh_sess|_octo|connect\.sid|session(?:id)?|sid))=([^;\s,"']+)/gi, '$1=<redacted>')
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer <redacted>')
}

function parseVersionOutput(value) {
  const matches = [...String(value).matchAll(/(?:^|["'\s])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=["'\s]|$)/g)]
  const candidate = matches.at(-1)?.[1]
  if (!candidate) {
    throw new Error(`npm 返回了无法识别的 dsh 版本：${quoteForLog(value)}`)
  }
  return candidate
}

function runProcess(command, args, options = {}) {
  const {
    cwd,
    env,
    logFile,
    onLine,
    onChild,
  } = options

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    onChild?.(child)
    const output = []
    const log = logFile ? createWriteStream(logFile, { flags: 'a' }) : undefined
    let stdoutBuffer = ''
    let stderrBuffer = ''

    const consume = (chunk, isError) => {
      const text = chunk.toString()
      output.push(text)
      if (log) log.write(quoteForLog(text))
      const bufferName = isError ? 'stderrBuffer' : 'stdoutBuffer'
      const next = `${isError ? stderrBuffer : stdoutBuffer}${text}`
      const lines = next.split(/\r?\n/)
      if (isError) stderrBuffer = lines.pop() ?? ''
      else stdoutBuffer = lines.pop() ?? ''
      for (const line of lines) onLine?.(quoteForLog(line), isError)
    }

    child.stdout.on('data', chunk => consume(chunk, false))
    child.stderr.on('data', chunk => consume(chunk, true))
    child.once('error', error => {
      onChild?.(null)
      log?.end()
      reject(error)
    })
    child.once('close', code => {
      onChild?.(null)
      if (stdoutBuffer) onLine?.(quoteForLog(stdoutBuffer), false)
      if (stderrBuffer) onLine?.(quoteForLog(stderrBuffer), true)
      log?.end()
      resolvePromise({ code: code ?? 1, output: output.join('') })
    })
  })
}

function formatTransferSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function npmCacheResponseSize(cacheDirectory, url) {
  const key = `make-fetch-happen:request-cache:${url}`
  const hash = createHash('sha256').update(key).digest('hex')
  const indexPath = join(cacheDirectory, '_cacache', 'index-v5', hash.slice(0, 2), hash.slice(2, 4), hash.slice(4))
  try {
    const records = readFileSync(indexPath, 'utf8').trim().split(/\r?\n/).reverse()
    for (const record of records) {
      const payload = JSON.parse(record.slice(record.indexOf('\t') + 1))
      if (payload.key === key && Number.isFinite(payload.size)) return payload.size
    }
  } catch {
    // The cache index may be written just after npm emits its completed request line.
  }
  return 0
}

function createNpmProgressTracker({ cacheDirectory, onStatus }) {
  const dependencyUrls = new Set()
  const tarballUrls = new Set()
  let transferredBytes = 0
  let progress = 25
  let currentPhase = '解析依赖'
  let currentProgressMeta = '正在读取官方包信息'
  const startedAt = Date.now()
  let lastActivityAt = startedAt

  const emit = (line, nextProgress, phase, progressMeta) => {
    progress = Math.max(progress, Math.min(90, Math.round(nextProgress)))
    currentPhase = phase
    currentProgressMeta = progressMeta
    onStatus?.({ phase: currentPhase, progress, progressMeta: currentProgressMeta, message: line, append: true })
  }

  const trackLine = line => {
    lastActivityAt = Date.now()
    const request = line.match(/^npm http (?:(?:fetch GET 200)|cache) (https:\/\/\S+)/)
    if (request) {
      const url = request[1]
      if (/\/-\/[^/]+\.tgz(?:\?|$)/.test(url)) {
        if (!tarballUrls.has(url)) {
          tarballUrls.add(url)
          transferredBytes += npmCacheResponseSize(cacheDirectory, url)
        }
        const expectedPackages = Math.max(dependencyUrls.size, tarballUrls.size)
        const ratio = expectedPackages > 0 ? tarballUrls.size / expectedPackages : 0
        emit(
          line,
          40 + ratio * 45,
          '下载安装',
          `已处理 ${tarballUrls.size}/${expectedPackages} 个包 · ${formatTransferSize(transferredBytes)}`,
        )
        return
      }
      dependencyUrls.add(url)
      const discoveryProgress = 25 + 15 * (1 - Math.exp(-dependencyUrls.size / 150))
      emit(line, discoveryProgress, '解析依赖', `已发现 ${dependencyUrls.size} 个依赖包`)
      return
    }

    if (/^npm info run /.test(line)) {
      emit(line, 86, '安装组件', `已处理 ${tarballUrls.size} 个包 · ${formatTransferSize(transferredBytes)}`)
      return
    }
    const added = line.match(/^added (\d+) packages?\b/)
    if (added) {
      emit(line, 90, '写入文件', `已安装 ${added[1]} 个包 · ${formatTransferSize(transferredBytes)}`)
      return
    }
    emit(line, progress, currentPhase, currentProgressMeta)
  }

  trackLine.heartbeat = () => {
    const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000)
    const idleSeconds = Math.floor((Date.now() - lastActivityAt) / 1000)
    const activity = idleSeconds >= 3 ? `npm 正在处理依赖树，已等待 ${idleSeconds} 秒` : `安装已运行 ${elapsedSeconds} 秒`
    onStatus?.({ phase: currentPhase, progress, progressMeta: `${currentProgressMeta} · ${activity}` })
  }
  return trackLine
}

class DshRuntimeManager {
  constructor({ app, packaged = app.isPackaged, dataRoot = process.env.DSH_DESKTOP_DATA } = {}) {
    this.app = app
    this.packaged = packaged
    this.appDirectory = packaged ? dirname(process.execPath) : resolve(__dirname)
    this.rootDirectory = dataRoot || this.defaultDataRoot()
    this.versionsDirectory = join(this.rootDirectory, 'dsh', 'versions')
    this.cacheDirectory = join(this.rootDirectory, 'npm-cache')
    this.logDirectory = join(this.rootDirectory, 'logs')
    this.backupDirectory = join(this.rootDirectory, 'backups')
    this.statePath = join(this.rootDirectory, 'launcher-state.json')
    this.installLockPath = join(this.rootDirectory, 'dsh-install.lock')
    this.activeChild = null
  }

  defaultDataRoot() {
    if (!this.packaged) return join(__dirname, '.desktop-data')
    const appDirectoryName = require('node:path').basename(this.appDirectory).toLowerCase()
    if (appDirectoryName === 'app') return join(dirname(this.appDirectory), 'Data')
    return join(this.appDirectory, 'Data')
  }

  ensureDirectories() {
    for (const directory of [
      this.rootDirectory,
      this.versionsDirectory,
      this.cacheDirectory,
      this.logDirectory,
      this.backupDirectory,
    ]) mkdirSync(directory, { recursive: true })
  }

  cleanupStagingDirectories() {
    this.ensureDirectories()
    for (const name of readdirSync(this.versionsDirectory)) {
      if (name.includes('.staging-')) {
        rmSync(join(this.versionsDirectory, name), { recursive: true, force: true })
      }
    }
  }

  async withInstallLock(action) {
    this.ensureDirectories()
    if (existsSync(this.installLockPath)) {
      let lockPid = 0
      try {
        lockPid = Number.parseInt(readFileSync(this.installLockPath, 'utf8'), 10)
      } catch {
        lockPid = 0
      }
      let active = false
      if (Number.isInteger(lockPid) && lockPid > 0) {
        try {
          process.kill(lockPid, 0)
          active = true
        } catch (error) {
          active = error?.code === 'EPERM'
        }
      }
      if (active) throw new Error('dsh 正在安装或更新，请稍后重试')
      rmSync(this.installLockPath, { force: true })
    }
    let descriptor
    try {
      descriptor = openSync(this.installLockPath, 'wx')
      writeFileSync(descriptor, `${process.pid}\n`, 'utf8')
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor)
        } catch {
          // Ignore cleanup errors while reporting the original lock failure.
        }
        rmSync(this.installLockPath, { force: true })
      }
      throw new Error(`dsh 正在安装或更新，请稍后重试：${error.message}`)
    }
    try {
      return await action()
    } finally {
      try {
        closeSync(descriptor)
      } catch {
        // The lock is still removed below even if the descriptor was closed by the OS.
      }
      rmSync(this.installLockPath, { force: true })
    }
  }

  getLogPath(name) {
    this.ensureDirectories()
    return join(this.logDirectory, name)
  }

  readState() {
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8'))
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      // A corrupt state file is recovered from the installed version folders.
    }
    return {
      activeVersion: null,
      previousVersion: null,
      pendingVersion: null,
      lastUpdateCheck: null,
    }
  }

  writeState(state, { backup = false } = {}) {
    this.ensureDirectories()
    if (backup && existsSync(this.statePath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      copyFileSync(this.statePath, join(this.backupDirectory, `launcher-state-${stamp}-${process.pid}.json`))
      const backups = readdirSync(this.backupDirectory)
        .filter(name => name.startsWith('launcher-state-') && name.endsWith('.json'))
        .sort()
      for (const name of backups.slice(0, -5)) {
        rmSync(join(this.backupDirectory, name), { force: true })
      }
    }
    const temporary = `${this.statePath}.tmp-${process.pid}`
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(temporary, this.statePath)
  }

  recoverState(state) {
    if (this.activeVersionIsUsable(state)) return state
    const installed = this.installedVersions()
    if (installed.length === 0) return state
    const recovered = {
      ...state,
      activeVersion: installed[0],
      previousVersion: state.previousVersion && existsSync(this.dshEntry(state.previousVersion))
        ? state.previousVersion
        : installed[1] ?? null,
      pendingVersion: state.pendingVersion && existsSync(this.dshEntry(state.pendingVersion))
        ? state.pendingVersion
        : null,
    }
    this.writeState(recovered)
    return recovered
  }

  runtimeTools() {
    if (this.packaged) {
      const nodeRoot = join(this.appDirectory, 'resources', 'runtime', 'node')
      return {
        node: join(nodeRoot, 'node.exe'),
        npmCli: join(nodeRoot, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        command: join(nodeRoot, 'node.exe'),
      }
    }
    return {
      node: process.env.DSH_NODE_EXE || 'node.exe',
      npmCli: process.env.DSH_NPM_CLI || null,
      command: process.env.DSH_NODE_EXE || 'node.exe',
    }
  }

  dshEntry(version) {
    return join(this.versionsDirectory, version, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  }

  installedVersions() {
    this.ensureDirectories()
    return readdirSync(this.versionsDirectory)
      .filter(name => VERSION_DIRECTORY_PATTERN.test(name) && existsSync(this.dshEntry(name)))
      .sort(compareVersions)
      .reverse()
  }

  pruneUnusedVersions(state) {
    const keep = new Set([state.activeVersion, state.previousVersion, state.pendingVersion].filter(Boolean))
    for (const version of this.installedVersions()) {
      if (!keep.has(version)) rmSync(join(this.versionsDirectory, version), { recursive: true, force: true })
    }
  }

  activeVersionIsUsable(state) {
    return Boolean(state.activeVersion && existsSync(this.dshEntry(state.activeVersion)))
  }

  async inspectEnvironment() {
    this.ensureDirectories()
    const tools = this.runtimeTools()
    const probe = async (command, args) => {
      try {
        const result = await runProcess(command, args, {
          cwd: this.rootDirectory,
          env: this.npmEnvironment(),
        })
        if (result.code !== 0) return { installed: false, version: null }
        const version = result.output.match(/v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/)?.[0] ?? null
        return { installed: Boolean(version), version }
      } catch {
        return { installed: false, version: null }
      }
    }

    const node = await probe(tools.node, ['--version'])
    const npmInvocation = this.npmInvocation()
    const npm = node.installed
      ? await probe(npmInvocation.command, [...npmInvocation.prefix, '--version'])
      : { installed: false, version: null }
    const state = this.readState()
    const recoveredVersion = this.activeVersionIsUsable(state)
      ? state.activeVersion
      : this.installedVersions()[0] ?? null
    const requirements = [
      {
        id: 'node',
        name: 'Node.js',
        detail: '桌面端内置运行时',
        installed: node.installed,
        version: node.version,
        installable: false,
      },
      {
        id: 'npm',
        name: 'npm',
        detail: '桌面端内置包管理器',
        installed: npm.installed,
        version: npm.version,
        installable: false,
      },
      {
        id: 'dsh',
        name: 'DeepSeek Harness',
        detail: '官方 dsh 命令行与 Web UI',
        installed: Boolean(recoveredVersion),
        version: recoveredVersion,
        installable: true,
      },
    ]
    return {
      ready: requirements.every(requirement => requirement.installed),
      requirements,
    }
  }

  npmInvocation() {
    const tools = this.runtimeTools()
    if (tools.npmCli) return { command: tools.node, prefix: [tools.npmCli] }
    if (process.platform === 'win32') {
      return { command: process.env.ComSpec || 'cmd.exe', prefix: ['/d', '/s', '/c', 'npm.cmd'] }
    }
    return { command: 'npm', prefix: [] }
  }

  npmEnvironment() {
    const tools = this.runtimeTools()
    const runtimeNodeDirectory = dirname(tools.node)
    const inheritedPath = process.env.PATH || process.env.Path || ''
    const pathEntries = runtimeNodeDirectory === '.'
      ? [inheritedPath]
      : [runtimeNodeDirectory, inheritedPath]
    return {
      ...process.env,
      PATH: pathEntries.filter(Boolean).join(delimiter),
      npm_config_cache: this.cacheDirectory,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
      npm_config_loglevel: 'info',
      ELECTRON_RUN_AS_NODE: undefined,
    }
  }

  cancelActiveProcess() {
    const child = this.activeChild
    if (!child || child.exitCode !== null) return false
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } else {
      child.kill('SIGTERM')
    }
    return true
  }

  async resolveLatestVersion({ onStatus } = {}) {
    this.ensureDirectories()
    const invocation = this.npmInvocation()
    const logPath = this.getLogPath('dsh-install.log')
    onStatus?.({ phase: '查询版本', progress: 15, message: '正在查询 dsh 最新版本…' })
    const result = await runProcess(
      invocation.command,
      [...invocation.prefix, 'view', PACKAGE_NAME, 'dist-tags.latest', '--json', '--cache', this.cacheDirectory],
      {
        cwd: this.rootDirectory,
        env: this.npmEnvironment(),
        logFile: logPath,
        onChild: child => { this.activeChild = child },
        onLine: line => onStatus?.({ phase: '查询版本', progress: 15, message: line, append: true }),
      },
    )
    if (result.code !== 0) throw new Error(`查询 dsh 版本失败，退出码 ${result.code}`)
    return parseVersionOutput(result.output)
  }

  async installVersion(version, { onStatus } = {}) {
    this.ensureDirectories()
    const stagingDirectory = join(this.versionsDirectory, `${version}.staging-${process.pid}`)
    rmSync(stagingDirectory, { recursive: true, force: true })
    const invocation = this.npmInvocation()
    const logPath = this.getLogPath('dsh-install.log')
    onStatus?.({ phase: '解析依赖', progress: 25, progressMeta: '正在读取官方包信息', message: `正在安装 dsh ${version}…` })
    const trackProgress = createNpmProgressTracker({ cacheDirectory: this.cacheDirectory, onStatus })
    const heartbeat = setInterval(() => trackProgress.heartbeat(), 1000)
    let result
    try {
      result = await runProcess(
        invocation.command,
        [
          ...invocation.prefix,
          'install',
          '--prefix', stagingDirectory,
          '--omit=dev',
          '--no-audit',
          '--no-fund',
          '--prefer-offline',
          '--cache', this.cacheDirectory,
          `${PACKAGE_NAME}@${version}`,
        ],
        {
          cwd: this.rootDirectory,
          env: this.npmEnvironment(),
          logFile: logPath,
          onChild: child => { this.activeChild = child },
          onLine: trackProgress,
        },
      )
    } finally {
      clearInterval(heartbeat)
    }
    if (result.code !== 0) {
      rmSync(stagingDirectory, { recursive: true, force: true })
      throw new Error(`安装 dsh ${version} 失败，退出码 ${result.code}`)
    }
    onStatus?.({ phase: '验证安装', progress: 95, message: `正在验证 dsh ${version}…` })
    const installedEntry = join(stagingDirectory, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    if (!existsSync(installedEntry)) {
      rmSync(stagingDirectory, { recursive: true, force: true })
      throw new Error(`dsh ${version} 安装完成但入口文件不存在`)
    }
    const targetDirectory = join(this.versionsDirectory, version)
    if (existsSync(targetDirectory)) rmSync(targetDirectory, { recursive: true, force: true })
    renameSync(stagingDirectory, targetDirectory)
    onStatus?.({ phase: '安装完成', progress: 100, message: `dsh ${version} 已安装` })
    return targetDirectory
  }

  async ensureInstalled({ onStatus } = {}) {
    return this.withInstallLock(async () => {
      this.cleanupStagingDirectories()
      const state = this.recoverState(this.readState())
      if (this.activeVersionIsUsable(state)) return state

      const version = await this.resolveLatestVersion({ onStatus })
      await this.installVersion(version, { onStatus })
      const nextState = {
        ...state,
        activeVersion: version,
        previousVersion: state.activeVersion,
        pendingVersion: null,
      }
      this.writeState(nextState, { backup: true })
      return nextState
    })
  }

  async checkForUpdate({ onStatus, force = false } = {}) {
    const state = this.readState()
    if (!this.activeVersionIsUsable(state)) return { state, updateAvailable: false }
    if (!force && state.lastUpdateCheck) {
      const elapsed = Date.now() - Date.parse(state.lastUpdateCheck)
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 24 * 60 * 60 * 1000) {
        return { state, latest: state.activeVersion, updateAvailable: false, skipped: true }
      }
    }
    const latest = await this.resolveLatestVersion({ onStatus })
    const checkedState = { ...state, lastUpdateCheck: new Date().toISOString() }
    this.writeState(checkedState)
    return { state: checkedState, latest, updateAvailable: latest !== state.activeVersion }
  }

  async downloadUpdate(version, { onStatus } = {}) {
    return this.withInstallLock(async () => {
      const state = this.readState()
      if (version === state.activeVersion) return state
      this.cleanupStagingDirectories()
      await this.installVersion(version, { onStatus })
      const nextState = { ...state, pendingVersion: version }
      this.writeState(nextState, { backup: true })
      return nextState
    })
  }

  async prepareUpdate({ onStatus } = {}) {
    const result = await this.checkForUpdate({ onStatus, force: true })
    if (!result.updateAvailable) return result
    const latest = result.latest
    onStatus?.({ phase: 'available', message: `发现 dsh 新版本 ${latest}` })
    const state = await this.downloadUpdate(latest, { onStatus })
    return { state, latest, updateAvailable: true }
  }

  activatePending() {
    const state = this.readState()
    if (!state.pendingVersion || !existsSync(this.dshEntry(state.pendingVersion))) return state
    const nextState = {
      ...state,
      activeVersion: state.pendingVersion,
      previousVersion: state.activeVersion,
      pendingVersion: null,
    }
    this.writeState(nextState, { backup: true })
    return nextState
  }

  rollback(state = this.readState()) {
    if (!state.previousVersion || !existsSync(this.dshEntry(state.previousVersion))) {
      throw new Error('没有可用的上一版 dsh')
    }
    const nextState = {
      ...state,
      activeVersion: state.previousVersion,
      previousVersion: state.activeVersion,
      pendingVersion: null,
    }
    this.writeState(nextState, { backup: true })
    return nextState
  }
}

module.exports = {
  createNpmProgressTracker,
  DshRuntimeManager,
  PACKAGE_NAME,
  quoteForLog,
  runProcess,
}
