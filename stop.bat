@echo off
setlocal
title Stop Kaoyan Open Server
cd /d "%~dp0"
if "%PORT%"=="" set "PORT=3120"
set "PID_FILE=logs\server.pid"
set "KAOYAN_STOP_ROOT=%~dp0"
set "FOUND=0"

if not exist "%PID_FILE%" goto :done
set "SAVED_PID="
set /p SAVED_PID=<"%PID_FILE%"
if "%SAVED_PID%"=="" goto :cleanup_pid

powershell -NoProfile -Command "$root = [System.IO.Path]::GetFullPath($env:KAOYAN_STOP_ROOT).TrimEnd('\'); $expected = Join-Path $root 'node_modules\next\dist\bin\next'; $pidVal = 0; if (-not [int]::TryParse($env:SAVED_PID, [ref]$pidVal)) { exit 1 }; $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $pidVal) -ErrorAction SilentlyContinue; if ($p -and $p.Name -ieq 'node.exe' -and $p.CommandLine -and $p.CommandLine.IndexOf($expected, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { Stop-Process -Id $p.ProcessId -Force; exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 goto :cleanup_pid
echo Stopping verified Kaoyan Open Node PID %SAVED_PID% from %PID_FILE% ...
set "FOUND=1"

:cleanup_pid
del /f /q "%PID_FILE%" >nul 2>&1

:done
if "%FOUND%"=="0" echo No verified Kaoyan Open server PID running. (If port %PORT% is occupied by another program, set PORT=3121 instead.)
if "%FOUND%"=="1" echo Server stopped.
exit /b 0
