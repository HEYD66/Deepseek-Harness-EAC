[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$sourceRoot = 'C:\InstallSource'
$outputRoot = 'C:\TestOutput'
$testRoot = Join-Path $env:USERPROFILE 'Desktop\DeepSeek Harness Sandbox'
$dshHome = Join-Path $env:USERPROFILE '.dsh'
$dshHomeExistedBefore = Test-Path -LiteralPath $dshHome
$resultPath = Join-Path $outputRoot 'sandbox-result.json'
$events = New-Object System.Collections.Generic.List[object]
$appProcess = $null
$dataRoot = $null

function Add-Event {
  param(
    [string]$Name,
    [object]$Value
  )
  $event = [pscustomobject]@{
    time = (Get-Date).ToUniversalTime().ToString('o')
    name = $Name
    value = $Value
  }
  [void]$events.Add($event)
  Write-Host ("[{0}] {1}: {2}" -f $event.time, $Name, ($Value | Out-String).Trim())
}

function Save-Result {
  param(
    [string]$Status,
    [string]$ErrorMessage = $null
  )
  $payload = [pscustomobject]@{
    status = $Status
    error = $ErrorMessage
    events = @($events.ToArray())
  }
  New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
  $payload | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding UTF8
}

function Stop-TestApp {
  if ($null -eq $appProcess) { return }
  try {
    if (-not $appProcess.HasExited) {
      & taskkill.exe /PID $appProcess.Id /T /F | Out-Null
      Start-Sleep -Seconds 2
    }
  } catch {
    Add-Event 'stop-app-warning' $_.Exception.Message
  }
}

function Export-Diagnostics {
  if ([string]::IsNullOrWhiteSpace($dataRoot)) { return }
  $installLog = Join-Path $dataRoot 'logs\dsh-install.log'
  if (-not (Test-Path -LiteralPath $installLog)) { return }
  $exportedLog = Join-Path $outputRoot 'dsh-install.log'
  Copy-Item -LiteralPath $installLog -Destination $exportedLog -Force
  Add-Event 'diagnostic-log' $exportedLog
}

try {
  Add-Event 'sandbox-user' $env:USERNAME
  Add-Event 'sandbox-os' (Get-CimInstance Win32_OperatingSystem).Caption

  $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
  $systemNpm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  Add-Event 'system-node-present' ([bool]$systemNode)
  Add-Event 'system-npm-present' ([bool]$systemNpm)

  $installer = Get-ChildItem -LiteralPath $sourceRoot -Filter 'DeepSeek-Harness-Setup-*.exe' -File |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if ($null -eq $installer) { throw 'Desktop installer not found' }
  Add-Event 'installer' $installer.FullName

  if (Test-Path -LiteralPath $testRoot) {
    Remove-Item -LiteralPath $testRoot -Recurse -Force
  }
  $installProcess = Start-Process -FilePath $installer.FullName -ArgumentList @('/S', "/D=$testRoot") -WindowStyle Hidden -Wait -PassThru
  Add-Event 'installer-exit-code' $installProcess.ExitCode
  if ($installProcess.ExitCode -ne 0) { throw "Installer exit code: $($installProcess.ExitCode)" }

  $appRoot = Join-Path $testRoot 'App'
  $dataRoot = Join-Path $testRoot 'Data'
  $appExe = Join-Path $appRoot 'DeepSeek Harness.exe'
  $internalNode = Join-Path $appRoot 'resources\runtime\node\node.exe'
  $uninstaller = Join-Path $testRoot 'Uninstall DeepSeek Harness.exe'

  for ($attempt = 0; $attempt -lt 60 -and -not (Test-Path -LiteralPath $appExe); $attempt++) {
    Start-Sleep -Seconds 1
  }
  if (-not (Test-Path -LiteralPath $appExe)) { throw 'App executable is missing after install' }
  if (-not (Test-Path -LiteralPath $internalNode)) { throw 'Bundled Node.js is missing' }
  Add-Event 'app-payload-installed' $appRoot

  $hadDshHomeOverride = Test-Path Env:DSH_HOME
  $oldDshHome = $env:DSH_HOME
  $hadAutoInstallOverride = Test-Path Env:DSH_DESKTOP_TEST_AUTO_INSTALL
  $oldAutoInstall = $env:DSH_DESKTOP_TEST_AUTO_INSTALL
  Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue
  $env:DSH_DESKTOP_TEST_AUTO_INSTALL = '1'
  try {
    $appProcess = Start-Process -FilePath $appExe -WorkingDirectory $appRoot -PassThru
  } finally {
    if ($hadDshHomeOverride) {
      $env:DSH_HOME = $oldDshHome
    } else {
      Remove-Item Env:DSH_HOME -ErrorAction SilentlyContinue
    }
    if ($hadAutoInstallOverride) {
      $env:DSH_DESKTOP_TEST_AUTO_INSTALL = $oldAutoInstall
    } else {
      Remove-Item Env:DSH_DESKTOP_TEST_AUTO_INSTALL -ErrorAction SilentlyContinue
    }
  }
  Add-Event 'app-pid' $appProcess.Id

  Start-Sleep -Seconds 3
  $prematureInstallLog = Join-Path $dataRoot 'logs\dsh-install.log'
  $prematureInstallLock = Join-Path $dataRoot 'dsh-install.lock'
  if ((Test-Path -LiteralPath $prematureInstallLog) -or (Test-Path -LiteralPath $prematureInstallLock)) {
    throw 'dsh installation started before the explicit install action'
  }
  Add-Event 'first-start-awaits-install-action' $true

  $web = $null
  for ($attempt = 0; $attempt -lt 900 -and $null -eq $web; $attempt++) {
    foreach ($port in 3080..3099) {
      try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/" -TimeoutSec 2
        if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 400) {
          $web = [pscustomobject]@{ port = $port; status = $response.StatusCode; length = $response.Content.Length }
          break
        }
      } catch {
        # dsh can spend several minutes installing npm dependencies on first run.
      }
    }
    $installLog = Join-Path $dataRoot 'logs\dsh-install.log'
    if (Test-Path -LiteralPath $installLog) {
      $installOutput = Get-Content -LiteralPath $installLog -Raw -ErrorAction SilentlyContinue
      if ($installOutput -match '(?im)^npm (?:error|ERR!)') {
        throw 'dsh npm installation failed; see dsh-install.log'
      }
    }
    if ($null -eq $web) { Start-Sleep -Seconds 1 }
  }
  if ($null -eq $web) { throw 'dsh Web UI was not detected within 15 minutes' }
  Add-Event 'web-ui' $web
  if (-not (Test-Path -LiteralPath $dataRoot)) { throw 'Data directory is missing after first startup' }
  Add-Event 'app-data-isolation' ([pscustomobject]@{ app = $appRoot; data = $dataRoot })

  $statePath = Join-Path $dataRoot 'launcher-state.json'
  if (-not (Test-Path -LiteralPath $statePath)) { throw 'launcher-state.json was not created' }
  $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  if ([string]::IsNullOrWhiteSpace($state.activeVersion)) { throw 'launcher-state.json has no activeVersion' }
  $entry = Join-Path $dataRoot "dsh\versions\$($state.activeVersion)\node_modules\@deepseek-ai\dsh\lib\bin.js"
  if (-not (Test-Path -LiteralPath $entry)) { throw "dsh entry is missing: $entry" }
  Add-Event 'dsh-version' $state.activeVersion

  Stop-TestApp
  $appProcess = $null
  if (-not (Test-Path -LiteralPath $uninstaller)) { throw 'Uninstaller not found' }
  $uninstallProcess = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
  Add-Event 'uninstaller-exit-code' $uninstallProcess.ExitCode
  Start-Sleep -Seconds 10
  if (Test-Path -LiteralPath $appRoot) { throw 'App still exists after uninstall' }
  if (-not (Test-Path -LiteralPath $dataRoot)) { throw 'Data was deleted by uninstall' }
  if ($dshHomeExistedBefore -and -not (Test-Path -LiteralPath $dshHome)) { throw 'User dsh home was deleted by uninstall' }
  Add-Event 'uninstall-preserved-data' $true
  Add-Event 'user-dsh-home-preserved' ([pscustomobject]@{ before = $dshHomeExistedBefore; after = (Test-Path -LiteralPath $dshHome) })
  Save-Result 'passed'
  Write-Host "Sandbox smoke test passed. Result: $resultPath"
  exit 0
} catch {
  Stop-TestApp
  Export-Diagnostics
  Add-Event 'error' $_.Exception.Message
  Save-Result 'failed' $_.Exception.Message
  Write-Error $_
  exit 1
}
