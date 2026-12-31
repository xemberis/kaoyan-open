@echo off
setlocal
title Kaoyan Open (Local Offline Study Engine)
cd /d "%~dp0"
if "%PORT%"=="" set "PORT=3120"
set "URL=http://127.0.0.1:%PORT%"
set "NO_BROWSER=0"
if /i "%~1"=="--no-browser" set "NO_BROWSER=1"
echo.
echo  =============================================
echo   Kaoyan Open (Local Offline Study Engine)
echo   URL: %URL%
echo  =============================================
echo.
node scripts\wait-ready.mjs "%URL%/api/health" 1200 --match-build >nul 2>&1
if "%errorlevel%"=="0" goto :open_browser
if "%errorlevel%"=="3" (
  echo  [ERROR] Cannot verify the installation and data selection on port %PORT%. Set PORT=3121 and retry.
  goto :failed
)
if "%errorlevel%"=="4" (
  echo  [ERROR] An older service does not report its instance. Set PORT=3121 or stop it from its original folder.
  goto :failed
)
if "%errorlevel%"=="2" (
  echo  [ERROR] This installation is running an earlier build. Stop the old service manually or set PORT=3121.
  goto :failed
)
if not "%errorlevel%"=="1" goto :failed
if not exist "apps\web\.next\BUILD_ID" call npm.cmd run build
if not exist "apps\web\.next\BUILD_ID" goto :failed
echo  Starting local server on 127.0.0.1:%PORT% ...
node scripts\launch-server.mjs %PORT%
if not "%errorlevel%"=="0" goto :failed
node scripts\wait-ready.mjs "%URL%/api/health" 30000 --match-build
if not "%errorlevel%"=="0" goto :failed
:open_browser
echo  Server ready at %URL%
echo  Run stop.bat to stop the background server.
if "%NO_BROWSER%"=="0" start "" "%URL%"
exit /b 0
:failed
echo  [ERROR] Failed to start server. Check logs\server.log
if "%NO_BROWSER%"=="0" pause
exit /b 1
