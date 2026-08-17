const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const https = require('node:https')

const desktopRoot = resolve(__dirname, '..')
const runtimeRoot = join(desktopRoot, 'runtime')
const cacheRoot = join(desktopRoot, '.cache')
const nodeVersion = process.env.DSH_NODE_VERSION || 'v24.18.1'
const archiveName = `node-${nodeVersion}-win-x64.zip`
const archivePath = join(cacheRoot, archiveName)
const shaPath = join(cacheRoot, `${nodeVersion}-SHASUMS256.txt`)

function download(url, destination) {
  return new Promise((resolvePromise, reject) => {
    const request = https.get(url, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume()
        download(new URL(response.headers.location, url).toString(), destination).then(resolvePromise, reject)
        return
      }
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`下载失败 ${response.statusCode}: ${url}`))
        return
      }
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.once('end', () => {
        try {
          writeFileSync(destination, Buffer.concat(chunks))
          resolvePromise()
        } catch (error) {
          reject(error)
        }
      })
    })
    request.once('error', reject)
  })
}

async function ensureDownload(url, destination) {
  if (existsSync(destination)) return
  console.log(`Downloading ${url}`)
  await download(url, destination)
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function expectedHash(contents) {
  const line = contents.split(/\r?\n/).find(value => {
    const normalized = value.trim()
    return normalized.endsWith(`  ${archiveName}`) || normalized.endsWith(` *${archiveName}`)
  })
  if (!line) throw new Error(`官方校验文件中没有 ${archiveName}`)
  return line.trim().split(/\s+/)[0].toLowerCase()
}

async function main() {
  if (process.platform !== 'win32') throw new Error('桌面安装器当前只支持 Windows x64')
  mkdirSync(cacheRoot, { recursive: true })
  await ensureDownload(`https://nodejs.org/dist/${nodeVersion}/${archiveName}`, archivePath)
  await ensureDownload(`https://nodejs.org/dist/${nodeVersion}/SHASUMS256.txt`, shaPath)
  const actual = sha256(archivePath)
  const expected = expectedHash(readFileSync(shaPath, 'utf8'))
  if (actual !== expected) throw new Error(`Node.js ZIP SHA-256 校验失败：expected=${expected}, actual=${actual}`)

  const extractRoot = join(cacheRoot, `${archiveName}.extracted`)
  rmSync(extractRoot, { recursive: true, force: true })
  mkdirSync(extractRoot, { recursive: true })
  const command = `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${extractRoot.replace(/'/g, "''")}' -Force`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error || result.status !== 0) throw result.error ?? new Error(`Expand-Archive failed (${result.status})`)

  const sourceRoot = join(extractRoot, `node-${nodeVersion}-win-x64`)
  rmSync(runtimeRoot, { recursive: true, force: true })
  mkdirSync(runtimeRoot, { recursive: true })
  const copy = spawnSync('robocopy', [sourceRoot, join(runtimeRoot, 'node'), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1'], {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (copy.error || (copy.status ?? 1) > 7) throw copy.error ?? new Error(`robocopy failed (${copy.status})`)
  console.log(`Staged official Node.js ${nodeVersion} at ${join(runtimeRoot, 'node')}`)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
