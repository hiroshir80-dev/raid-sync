@echo off
rem RAID SYNC を Windows で起動する（ダブルクリックで実行）
chcp 65001 > nul
cd /d "%~dp0"

where node > nul 2>&1
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ から LTS 版を入れてください。
  pause
  exit /b 1
)

if not exist node_modules (
  echo 初回セットアップ中...
  call npm install --no-audit --no-fund || goto :fail
)

rem 画面を書き出す（ソースを変えたときも毎回作り直す）
call npm run build || goto :fail

if "%PORT%"=="" set PORT=8080
echo.
echo RAID SYNC: http://localhost:%PORT%/  （止めるときはこの画面で Ctrl+C）
start "" http://localhost:%PORT%/
node server\server.js
pause
exit /b 0

:fail
echo 起動に失敗しました。上のメッセージを確認してください。
pause
exit /b 1
