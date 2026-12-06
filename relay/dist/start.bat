@echo off
chcp 65001 >nul
cd /d "%~dp0"
LabRelay.exe
echo.
echo 中繼器已結束。若上方有錯誤訊息，請依訊息修正 relay.json（例如埠號被占用）。
pause
