@echo off
setlocal enabledelayedexpansion
title M-todo · claude-infinity
color 0E

REM ================================================================
REM  MTODO.bat — UM CLIQUE: instala o que faltar e abre as contas
REM ================================================================

set "APP_DIR=%LOCALAPPDATA%\MTodo"
set "SRC="
if exist "%APP_DIR%" (
  for /d %%D in ("%APP_DIR%\M-todo-CI-claude-infinity-*") do set "SRC=%%D"
)

REM --- se o app ja esta instalado, so roda o auto ---
if exist "%SRC%\bin\m-todo.js" goto :RUN

REM --- senao, baixa o zip do repo e instala (sem admin, sem UAC) ---
echo.
echo   ====================================
echo      M-TODO · claude-infinity
echo      instalando...
echo   ====================================
echo.
echo [1/3] Baixando o app...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -Uri 'https://github.com/Eliene-byte/M-todo-CI-claude-infinity-/archive/refs/heads/main.zip' -OutFile '%TEMP%\mtodo.zip' -UseBasicParsing } catch { exit 1 }"
if errorlevel 1 ( echo      sem internet? & pause & exit /b 1 )
if not exist "%APP_DIR%" mkdir "%APP_DIR%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%TEMP%\mtodo.zip' -DestinationPath '%APP_DIR%' -Force"
for /d %%D in ("%APP_DIR%\M-todo-CI-claude-infinity-*") do set "SRC=%%D"
if not exist "%SRC%\bin\m-todo.js" ( echo      extracao falhou. & pause & exit /b 1 )

echo [2/3] Dependencias + browser...
pushd "%SRC%"
call npm install --no-audit --no-fund >nul 2>nul
call npx playwright install chromium >nul 2>nul
popd

:RUN
echo [3/3] Abrindo as contas (visivel)...
cd /d "%SRC%"
node bin\m-todo.js auto --parallel 1

echo.
echo   fim.
pause
exit /b
