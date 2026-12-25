@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

call "%~dp0MoGame_Windows.bat" --user-data-dir="%TEMP%\survev-p2" %*
exit /b %errorlevel%
