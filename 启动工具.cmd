@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  pause
  exit /b 1
)
if not exist node_modules\typescript (
  call npm ci
  if errorlevel 1 goto failed
)
call npm run build
if errorlevel 1 goto failed
node dist\server\main.js --open
if errorlevel 1 goto failed
exit /b 0
:failed
echo The local service could not start. See the error above.
pause
exit /b 1
