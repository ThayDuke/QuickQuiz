@echo off
chcp 65001 >nul
title QuickQuiz Static Preview Server
echo ===================================================
echo     QUICKQUIZ (QQ) - LOCAL PREVIEW SERVER
echo ===================================================
echo.
echo [*] Đang khởi động Python HTTP server tại thư mục public...
echo [*] Server: http://localhost:8788
echo.

start "" "http://localhost:8788"
python -m http.server 8788 -d public

pause
