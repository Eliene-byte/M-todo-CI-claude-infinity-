@echo off
setlocal enabledelayedexpansion
title M-todo · instalador
color 0E

REM ================================================================
REM  M - T O D O   ·   claude-infinity   ·   instalador blindado
REM ================================================================

REM --- 0) auto-elevacao (UAC) para conseguir instalar Node e WARP ---
net session >nul 2>&1
if errorlevel 1 (
  echo Pedindo permissoes de administrador...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Start-Process -FilePath '%~f0' -Verb RunAs -ErrorAction Stop } catch { exit 1 }"
  if errorlevel 1 (
    echo.
    echo   permissao negada ou UAC cancelado - clique com o botao direito e escolha Executar como administrador.
    pause
  )
  exit /b
)

echo.
echo   ==============================================
echo      M - T O D O   ·   claude-infinity
echo      instalador automatico
echo   ==============================================
echo.

set "APP_DIR=%LOCALAPPDATA%\MTodo"
set "REPO_ZIP=https://github.com/Eliene-byte/M-todo-CI-claude-infinity-/archive/refs/heads/main.zip"
set "NODE_MSI=https://nodejs.org/dist/v20.18.1/node-v20.18.1-x64.msi"
set "WARP_MSI=https://raw.githubusercontent.com/Eliene-byte/Craude-ultra/main/Cloudflare_WARP_2026.8.2115.0.msi"

REM ---------------------------------------------------------------
REM 1) Node.js  (instala se faltar e RECARREGA o PATH sem reabrir)
REM ---------------------------------------------------------------
set "NODE_OK="
where node >nul 2>nul && set "NODE_OK=1"
if not defined NODE_OK if exist "%ProgramFiles%\nodejs\node.exe" (
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
  set "NODE_OK=1"
)

if not defined NODE_OK (
  echo [1/6] Node.js ausente - instalando...
  where winget >nul 2>nul
  if not errorlevel 1 (
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements >nul 2>nul
  )
  if not exist "%ProgramFiles%\nodejs\node.exe" (
    echo       baixando MSI do Node.js...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -Uri '%NODE_MSI%' -OutFile '%TEMP%\node.msi' -UseBasicParsing } catch { exit 1 }"
    if not errorlevel 1 msiexec /i "%TEMP%\node.msi" /qn /norestart
  )
  REM recarrega o PATH desta sessao a partir do sistema (sem reabrir janela)
  for /f "tokens=2*" %%A in ('reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul ^| find "Path"') do set "SYSPATH=%%B"
  if defined SYSPATH set "PATH=%ProgramFiles%\nodejs;%SYSPATH%;%PATH%"
  where node >nul 2>nul && set "NODE_OK=1"
)

if not defined NODE_OK (
  echo      FALHOU: Node.js nao instalou. Instale manualmente em nodejs.org e rode de novo.
  pause & exit /b 1
)
echo [1/6] Node ok

REM ---------------------------------------------------------------
REM 2) baixar o app
REM ---------------------------------------------------------------
if not exist "%APP_DIR%" mkdir "%APP_DIR%"
echo [2/6] Baixando o aplicativo...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -Uri '%REPO_ZIP%' -OutFile '%TEMP%\mtodo.zip' -UseBasicParsing } catch { exit 1 }"
if errorlevel 1 (
  echo      falha no download do zip. Cheque a internet.
  pause & exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%TEMP%\mtodo.zip' -DestinationPath '%APP_DIR%' -Force"
set "SRC="
for /d %%D in ("%APP_DIR%\M-todo-CI-claude-infinity-*") do set "SRC=%%D"
if not exist "%SRC%\bin\m-todo.js" (
  echo      estrutura inesperada depois de extrair.
  pause & exit /b 1
)
echo      app em: %SRC%

REM ---------------------------------------------------------------
REM 3) dependencias (playwright e opcional)
REM ---------------------------------------------------------------
echo [3/6] Dependencias ^(playwright e opcional^)...
pushd "%SRC%"
call npm install --no-audit --no-fund >nul 2>nul
popd

REM ---------------------------------------------------------------
REM 4) Cloudflare WARP (Cloudflare One client)
REM ---------------------------------------------------------------
set "WARP_OK="
set "PF86=%ProgramFiles(x86)%"
if exist "%ProgramFiles%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"
if exist "%PF86%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"
if exist "%ProgramData%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"

if defined WARP_OK (
  echo [4/6] Cloudflare WARP ja instalado
) else (
  echo [4/6] Baixando e instalando Cloudflare WARP...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -Uri '%WARP_MSI%' -OutFile '%TEMP%\warp.msi' -UseBasicParsing } catch { exit 1 }"
  if errorlevel 1 (
    echo      falha ao baixar o WARP MSI ^(segue sem ele^)
  ) else (
    msiexec /i "%TEMP%\warp.msi" /qn /norestart
    if errorlevel 1 (
      echo      msiexec retornou erro - WARP nao instalou ^(pode seguir sem^)
    ) else (
      echo      WARP instalado
    )
  )
)

REM ---------------------------------------------------------------
REM 5) atalho na Area de Trabalho
REM ---------------------------------------------------------------
echo [5/6] Criando atalho na Area de Trabalho...
set "DESKTOP=%USERPROFILE%\Desktop"
if not exist "%DESKTOP%" set "DESKTOP=%USERPROFILE%\OneDrive\Desktop"
> "%DESKTOP%\M-todo.bat" echo @echo off
>> "%DESKTOP%\M-todo.bat" echo title M-todo - claude-infinity
>> "%DESKTOP%\M-todo.bat" echo color 0E
>> "%DESKTOP%\M-todo.bat" echo cd /d "%SRC%"
>> "%DESKTOP%\M-todo.bat" echo node bin\m-todo-wizard.js
>> "%DESKTOP%\M-todo.bat" echo pause
echo      atalho: %DESKTOP%\M-todo.bat

REM ---------------------------------------------------------------
REM 6) abre o app
REM ---------------------------------------------------------------
echo [6/6] Abrindo o app...
echo.
pushd "%SRC%"
node bin\m-todo-wizard.js
popd
echo.
echo   Pronto. Para reabrir: %DESKTOP%\M-todo.bat
echo.
pause
