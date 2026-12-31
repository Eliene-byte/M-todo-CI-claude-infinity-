@echo off
REM M-todo · launcher — abre um terminal dedicado (app) no tema escuro
title M-todo · claude-infinity
color 0E
cd /d "%~dp0"
echo.
echo   M-todo · claude-infinity
echo   rotacao de contas de agentes
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo   Node.js nao encontrado. Rode o MTODO-SETUP.bat.
  pause
  exit /b 1
)
if exist "bin\m-todo-wizard.js" (
  node bin\m-todo-wizard.js
) else (
  node bin\m-todo.js status
)
if errorlevel 1 echo   o app terminou com erro - veja a mensagem acima.
echo.
pause
