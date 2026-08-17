@echo off
setlocal
set "outputRoot=C:\TestOutput"
if not exist "%outputRoot%" mkdir "%outputRoot%"
if exist "%outputRoot%\sandbox-logon.txt" del /q "%outputRoot%\sandbox-logon.txt"
if exist "%outputRoot%\sandbox-result.json" del /q "%outputRoot%\sandbox-result.json"
if exist "%outputRoot%\dsh-install.log" del /q "%outputRoot%\dsh-install.log"
> "%outputRoot%\sandbox-logon.txt" echo logon-command-start
where powershell.exe >> "%outputRoot%\sandbox-logon.txt" 2>&1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\SandboxScript\SandboxSmokeTest.ps1" >> "%outputRoot%\sandbox-logon.txt" 2>&1
set "exitCode=%ERRORLEVEL%"
>> "%outputRoot%\sandbox-logon.txt" echo exit-code=%exitCode%
if not exist "%outputRoot%\sandbox-result.json" (
  > "%outputRoot%\sandbox-result.json" echo {"status":"failed","error":"SandboxSmokeTest.ps1 did not produce a result"}
)
exit /b %exitCode%
