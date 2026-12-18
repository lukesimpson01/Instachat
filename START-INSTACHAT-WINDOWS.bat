@echo off
setlocal
title InstaChat - Windows
cd /d "%~dp0"

echo.
echo   InstaChat - Windows
echo   Preparing your local development environment...
echo.

where node >nul 2>nul
if errorlevel 1 goto install_node
where npm >nul 2>nul
if errorlevel 1 goto install_node
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 goto install_node
goto run_app

:install_node
echo Node.js 24 LTS is required. Attempting automatic installation...
where winget >nul 2>nul
if errorlevel 1 goto manual_node
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto manual_node
echo.
echo Node.js has been installed. Refreshing PATH from Windows settings...
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%P"
where node >nul 2>nul
if errorlevel 1 goto manual_node
goto run_app

:manual_node
echo Automatic installation is unavailable.
start "" "https://nodejs.org/en/download"
echo Install Node.js 24 LTS, then double-click this launcher again.
pause
exit /b 1

:run_app
node "scripts\dev-launcher.mjs"
if errorlevel 1 (
  echo.
  echo InstaChat could not start. Review the error above.
  pause
)
endlocal
