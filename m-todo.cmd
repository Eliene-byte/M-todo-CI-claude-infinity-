@echo off
REM M-todo · launcher — abre um terminal dedicado (app) no tema escuro
title M-todo · claude-infinity
color 0E
cd /d "%~dp0"
echo.
echo   M-todo · claude-infinity
echo   rotacao de contas de agentes
echo.
if exist "bin\m-todo-wizard.js" (
  node bin\m-todo-wizard.js
) else (
  node bin\m-todo.js status
)
echo.
pause
