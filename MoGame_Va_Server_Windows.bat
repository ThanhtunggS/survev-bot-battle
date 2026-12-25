@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

set "SERVER_BAT=%~dp0..\botbattle-survev-sourcecode\ChayServer_Windows.bat"
if not exist "%SERVER_BAT%" (
    echo [LOI] Khong tim thay server tai:
    echo   %SERVER_BAT%
    echo Hay dam bao thu muc botbattle-survev-sourcecode nam cung cap voi survev-bot-battle.
    echo.
    pause
    exit /b 1
)

echo [Survev Bot Battle] Dang khoi chay Server Local trong cua so rieng...
start "Survev Bot Battle Server" cmd /k call "%SERVER_BAT%"

echo [Survev Bot Battle] Cho server khoi dong (3 giay)...
timeout /t 3 /nobreak >nul

call "%~dp0MoGame_Windows.bat" %*
exit /b %errorlevel%
