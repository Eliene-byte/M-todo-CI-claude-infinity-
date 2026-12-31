@echo off
setlocal enabledelayedexpansion
title M-todo - claude-infinity
color 0E
set "APP_DIR=%LOCALAPPDATA%\MTodo"
set "SRC="
if exist "%APP_DIR%" (
  for /d %%D in ("%APP_DIR%\M-todo-CI-claude-infinity-*") do set "SRC=%%D"
)
if exist "%SRC%\bin\m-todo.js" goto :RUN
echo.
echo   ====================================
echo      M-TODO - claude-infinity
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
call npm install --no-audit --no-fund >> "%TEMP%\mtodo-setup.log" 2>&1
call npx playwright install chromium >> "%TEMP%\mtodo-setup.log" 2>&1
call node bin\m-todo.js camoucat fetch --conns 16
popd
:RUN
where node >nul 2>nul
if errorlevel 1 (
  echo   Node.js nao encontrado. Rode o MTODO-SETUP.bat para instalar.
  pause
  exit /b 1
)
echo [3/3] Camoucat + gerando contas e abrindo (visivel)...
cd /d "%SRC%"
node bin\m-todo.js camoucat status
node bin\m-todo.js auto --parallel 1
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" ( echo   o app terminou com erro - veja a mensagem acima. ) else ( echo   fim. )
echo.
pause
exit /b
