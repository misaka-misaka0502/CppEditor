@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"

set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"

if exist "node_modules\electron\dist\electron.exe" if exist "node_modules\node-pty\lib\index.js" if exist "node_modules\@xterm\xterm\lib\xterm.js" if exist "node_modules\@xterm\addon-fit\lib\addon-fit.js" goto :start

echo [CppEditor] Dependencies not found. Installing, please wait...
call npm.cmd install
if errorlevel 1 (
  echo [CppEditor] npm install failed. Please make sure Node.js is installed.
  pause
  exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo [CppEditor] Downloading Electron runtime...
  node "node_modules\electron\install.js"
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo [CppEditor] Electron runtime is still missing.
  echo [CppEditor] Please run: node "node_modules\electron\install.js"
  pause
  exit /b 1
)

:start
cd /d "%~dp0"
set "APP_DIR=%CD%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath (Join-Path $env:APP_DIR 'node_modules\electron\dist\electron.exe') -ArgumentList '.' -WorkingDirectory $env:APP_DIR"
if errorlevel 1 goto :direct
endlocal
exit /b 0

:direct
"%~dp0node_modules\electron\dist\electron.exe" .
endlocal
