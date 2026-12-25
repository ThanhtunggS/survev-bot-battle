@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

title Survev Bot Battle — Windows Launcher

rem Ensure Node.js is on PATH (check standard install folders if not yet refreshed)
where node >nul 2>nul
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
    if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
    echo [Survev Bot Battle] Khong tim thay Node.js. Dang thu tu dong cai dat Node.js LTS qua winget...
    where winget >nul 2>nul
    if not errorlevel 1 (
        winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
        if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
        if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
    )
)

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo [LOI] May chua co Node.js. Vui long cai Node.js v22 LTS tu https://nodejs.org/
    echo Sau khi cai xong, bam dup lai file MoGame_Windows.bat nay.
    echo.
    pause
    exit /b 1
)

if not exist "%~dp0node_modules\electron\dist\electron.exe" (
    echo [Survev Bot Battle] Dang cai dat thu vien lan dau ^(npm install^)...
    call npm install
    if errorlevel 1 (
        echo.
        echo [LOI] npm install that bai. Vui long kiem tra mang Internet va thu lai.
        pause
        exit /b 1
    )
)

if exist "%~dp0node_modules\electron\dist\electron.exe" (
    start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." %*
) else (
    call "%~dp0node_modules\.bin\electron.cmd" . %*
)
exit /b 0
