@echo off
rem RAID SYNC を家の外から開けるようにする（Cloudflare の一時 URL を発行）
rem 先に start-windows.bat でサーバーを起動しておくこと
chcp 65001 > nul

set CF="%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not exist %CF% set CF="%ProgramFiles%\cloudflared\cloudflared.exe"
if not exist %CF% (
  echo cloudflared が見つかりません。次のコマンドで入れてください:
  echo   winget install --id Cloudflare.cloudflared -e
  pause
  exit /b 1
)

if "%PORT%"=="" set PORT=8080
echo 下に出る https://....trycloudflare.com がギルドメンバーに渡す URL です。
echo このウィンドウを閉じると URL は使えなくなります（起動し直すと URL が変わります）。
echo.
%CF% tunnel --no-autoupdate --url http://localhost:%PORT%
pause
