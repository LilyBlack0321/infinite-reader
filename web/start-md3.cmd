@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22.12+ first. & pause & exit /b 1)
if not exist node_modules\vite\package.json goto install
if exist node_modules\@excalidraw\excalidraw\package.json goto launch
:install
call npm.cmd ci --no-audit --no-fund
if errorlevel 1 goto failed
:launch
call npm.cmd run md3
if errorlevel 1 goto failed
exit /b 0
:failed
echo Failed to start. Check the message above before trying again.
pause
exit /b 1
