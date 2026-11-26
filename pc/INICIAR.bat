@echo off
title Alabanzas MMM - Servidor
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Falta instalar Node.js. Descargalo gratis de https://nodejs.org  ^(version LTS^)
  echo  Instalalo y vuelve a abrir este archivo.
  echo.
  pause
  exit /b
)
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:3000/control"
node server.js
pause
