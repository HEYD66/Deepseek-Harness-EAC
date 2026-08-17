const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const desktopRoot = resolve(__dirname, '..')
const releaseRoot = join(desktopRoot, 'release')
const sandboxScriptRoot = join(desktopRoot, 'sandbox')
const outputRoot = join(desktopRoot, '.cache', 'sandbox-output')
const configPath = join(desktopRoot, '.cache', 'DeepSeek-Harness-Sandbox.wsb')

function xmlEscape(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

mkdirSync(outputRoot, { recursive: true })
const releasePath = xmlEscape(releaseRoot)
const sandboxScriptPath = xmlEscape(sandboxScriptRoot)
const writableOutputPath = xmlEscape(outputRoot)
const config = `<?xml version="1.0" encoding="utf-8"?>
<Configuration>
  <vGPU>Disable</vGPU>
  <Networking>Enable</Networking>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>${releasePath}</HostFolder>
      <SandboxFolder>C:\\InstallSource</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
    <MappedFolder>
      <HostFolder>${sandboxScriptPath}</HostFolder>
      <SandboxFolder>C:\\SandboxScript</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
    <MappedFolder>
      <HostFolder>${writableOutputPath}</HostFolder>
      <SandboxFolder>C:\\TestOutput</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\SandboxScript\\SandboxSmokeTest.ps1</Command>
  </LogonCommand>
</Configuration>
`

writeFileSync(configPath, config, 'utf8')
console.log(`Generated Windows Sandbox config: ${configPath}`)
console.log(`Writable Sandbox result directory: ${outputRoot}`)
