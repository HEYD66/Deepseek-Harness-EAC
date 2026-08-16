const { spawnSync } = require('node:child_process')
const { copyFileSync, existsSync, mkdirSync, rmSync } = require('node:fs')
const { cp, lstat, realpath, readdir, rm } = require('node:fs/promises')
const { dirname, join, resolve, sep } = require('node:path')

const desktopRoot = resolve(__dirname, '..')
const repoRoot = resolve(desktopRoot, '..', '..')
const runtimeRoot = join(desktopRoot, 'runtime')
const deployRoot = join(resolve(repoRoot, '..'), '.dsh-desktop-runtime-stage')
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

async function findSymlink(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const metadata = await lstat(path)
    if (metadata.isSymbolicLink()) return path
    if (metadata.isDirectory()) {
      const nested = await findSymlink(path)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

async function materializeStagedLinks() {
  const nodeModules = join(deployRoot, 'node_modules')
  let remaining = await findSymlink(nodeModules)
  while (remaining !== undefined) {
    const segments = remaining.slice(nodeModules.length + 1).split(sep)
    const binIndex = segments.lastIndexOf('.bin')
    if (binIndex >= 0) {
      await rm(join(nodeModules, ...segments.slice(0, binIndex + 1)), { recursive: true, force: true })
      remaining = await findSymlink(nodeModules)
      continue
    }
    const source = await realpath(remaining)
    const nestedNodeModules = join(source, 'node_modules')
    await rm(remaining, { recursive: true, force: true })
    await cp(source, remaining, {
      recursive: true,
      dereference: true,
      filter: path => path !== nestedNodeModules && !path.startsWith(nestedNodeModules + sep),
    })
    remaining = await findSymlink(nodeModules)
  }
}

async function restoreLegacyHoists() {
  const manifest = JSON.parse(await require('node:fs/promises').readFile(join(deployRoot, 'package.json'), 'utf8'))
  const sourceNodeModules = join(repoRoot, 'apps', 'cli', 'node_modules')
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    const destination = join(deployRoot, 'node_modules', dependency)
    if (existsSync(destination)) continue
    const source = join(sourceNodeModules, dependency)
    if (!existsSync(source)) throw new Error(`Deployed dependency is missing: ${dependency}`)
    await require('node:fs/promises').mkdir(dirname(destination), { recursive: true })
    const nestedNodeModules = join(source, 'node_modules')
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      filter: path => path !== nestedNodeModules && !path.startsWith(nestedNodeModules + sep),
    })
  }
}

async function main() {
  rmSync(runtimeRoot, { recursive: true, force: true })
  rmSync(deployRoot, { recursive: true, force: true })
  mkdirSync(dirname(runtimeRoot), { recursive: true })
  mkdirSync(runtimeRoot, { recursive: true })

  const result = spawnSync(
    pnpm,
    [
      '--filter=@deepseek-ai/dsh',
      'deploy',
      '--prod',
      '--legacy',
      '--config.node-linker=hoisted',
      '--config.auto-install-peers=false',
      '--config.link-workspace-packages=true',
      '--config.confirmModulesPurge=false',
      deployRoot,
    ],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        CI: 'true',
        PNPM_CONFIG_CONFIRM_MODULES_PURGE: 'false',
        npm_config_confirm_modules_purge: 'false',
      },
    },
  )
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(`pnpm deploy failed (exit ${result.status})`)
  }

  await restoreLegacyHoists()
  console.log('Materializing deploy-time workspace links...')
  await materializeStagedLinks()

  const nodeSource = process.env.DSH_NODE_EXE || process.execPath
  copyFileSync(nodeSource, join(runtimeRoot, 'node.exe'))

  const copyResult = process.platform === 'win32'
    ? spawnSync(
        'robocopy',
        [deployRoot, runtimeRoot, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1'],
        { cwd: repoRoot, stdio: 'inherit', shell: false },
      )
    : spawnSync('cp', ['-R', `${deployRoot}/.`, runtimeRoot], {
        cwd: repoRoot,
        stdio: 'inherit',
        shell: false,
      })
  if (copyResult.error || (copyResult.status ?? 1) > (process.platform === 'win32' ? 7 : 0)) {
    throw copyResult.error ?? new Error(`Failed to copy runtime (exit ${copyResult.status})`)
  }
  const nodeLicense = join(dirname(nodeSource), 'LICENSE')
  if (existsSync(nodeLicense)) copyFileSync(nodeLicense, join(runtimeRoot, 'node.LICENSE.txt'))

  const notices = join(repoRoot, 'THIRD_PARTY_NOTICES.md')
  if (existsSync(notices)) copyFileSync(notices, join(runtimeRoot, 'THIRD_PARTY_NOTICES.md'))

  console.log(`Staged self-contained runtime at ${runtimeRoot}`)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
