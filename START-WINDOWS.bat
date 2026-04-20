@echo off
title VBM ENGINE LAUNCHER
color 0B

echo.
echo  ██╗   ██╗██████╗ ███╗   ███╗
echo  ██║   ██║██╔══██╗████╗ ████║
echo  ██║   ██║██████╔╝██╔████╔██║
echo  ╚██╗ ██╔╝██╔══██╗██║╚██╔╝██║
echo   ╚████╔╝ ██████╔╝██║     ██║
echo    ╚═══╝  ╚═════╝ ╚═╝     ╚═╝
echo.
echo  RESONANCE FIELD ENGINE
echo  1.2.4.8.7.5 . 3.6.9 . infinity
echo.

:: Check for Node.js
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo  [ERROR] Node.js not found.
    echo.
    echo  Please install Node.js from: https://nodejs.org
    echo  Then run this file again.
    echo.
    echo  Press any key to open the Node.js download page...
    pause >nul
    start https://nodejs.org/en/download
    exit /b 1
)

:: Show Node version
for /f "tokens=*" %%v in ('node --version') do set NODE_VER=%%v
echo  Node.js %NODE_VER% found
echo.

:: Run the launcher
echo  Starting VBM Engine server...
echo  Browser will open automatically.
echo  Close this window to stop the server.
echo.

cd /d "%~dp0"
node vbm-start.js

if %errorlevel% neq 0 (
    echo.
    echo  [ERROR] Something went wrong.
    echo  Make sure vbm-start.js is in the same folder as this file.
    echo.
    pause
)
