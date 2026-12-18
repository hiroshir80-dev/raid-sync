@echo off
rem RAID SYNC server (task scheduler) restart. Asks for admin rights.
rem ASCII only on purpose: non-ASCII text can break cmd parsing.
rem Each run is written to restart-log.txt next to this file.
set "LOG=%~dp0restart-log.txt"
echo %date% %time% start>> "%LOG%"
net session >nul 2>&1
if not errorlevel 1 goto admin

echo.
echo   A Windows "User Account Control" window will open.
echo   Please press "Yes".
echo   (If you do not see it, click the blinking shield icon on the taskbar.)
echo.
echo   asking for admin rights>> "%LOG%"
powershell -NoProfile -Command "try { Start-Process -FilePath '%~f0' -Verb RunAs -ErrorAction Stop } catch { Add-Content -Path '%LOG%' -Value '  admin refused'; Write-Host '  Not restarted: admin rights were refused.' -ForegroundColor Red; Start-Sleep 8 }"
exit /b

:admin
echo   running as admin>> "%LOG%"
echo [1/4] Stopping the task...
schtasks /End /TN "RAID SYNC server" >> "%LOG%" 2>&1
timeout /t 2 /nobreak >nul

rem The task may report "not running" while the old server still holds port 8080.
echo [2/4] Stopping the old server on port 8080...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $m = '  stop PID ' + $_.OwningProcess; Write-Host $m; Add-Content -Path '%LOG%' -Value $m; Stop-Process -Id $_.OwningProcess -Force }"
timeout /t 2 /nobreak >nul

echo [3/4] Starting the task...
schtasks /Run /TN "RAID SYNC server" >> "%LOG%" 2>&1
timeout /t 4 /nobreak >nul

echo [4/4] Checking...
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue; if ($c) { $m = 'OK: server is running (PID ' + $c.OwningProcess + ')'; Write-Host $m -ForegroundColor Green } else { $m = 'NG: server is not running on 8080'; Write-Host $m -ForegroundColor Red }; Add-Content -Path '%LOG%' -Value ('  ' + $m)"
echo.
echo Finished. Press any key to close.
pause >nul
