@echo off
rem RAID SYNC server (task scheduler) restart. Asks for admin rights.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
schtasks /End /TN "RAID SYNC server"
timeout /t 2 /nobreak >nul
schtasks /Run /TN "RAID SYNC server"
echo.
echo Done. You can close this window.
timeout /t 5
