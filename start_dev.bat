@echo off
chcp 65001 >nul
title QuickQuiz Dev Server (Cloudflare Pages + Functions)
echo ===================================================
echo     QUICKQUIZ (QQ) - CLOUDFLARE PAGES DEV SERVER
echo ===================================================
echo.
echo [*] Đang khởi động Cloudflare Wrangler Pages dev...
echo [*] Server: http://localhost:8788
echo.

start "" "http://localhost:8788"
call npx wrangler pages dev public --port 8788

pause
