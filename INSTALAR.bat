@echo off
setlocal enabledelayedexpansion
title M-todo · instalador
color 0E

echo.
echo   ==============================================
echo      M - T O D O   ·   claude-infinity
echo      instalador automatico
echo   ==============================================
echo.

set "APP_DIR=%LOCALAPPDATA%\MTodo"
set "REPO_ZIP=https://github.com/Eliene-byte/M-todo-CI-claude-infinity-/archive/refs/heads/main.zip"
set "WARP_MSI=https://raw.githubusercontent.com/Eliene-byte/Craude-ultra/main/Cloudflare_WARP_2026.8.2115.0.msi"
set "WARP_LOCAL=%APP_DIR%\Cloudflare_WARP_2026.8.2115.0.msi"

REM ---------------------------------------------------------------
REM 1) Node.js
REM ---------------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo [1/6] Node.js nao encontrado. Baixando MSI...
  where winget >nul 2>nul
  if not errorlevel 1 (
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  )
  if errorlevel 1 (
    echo       winget indisponivel; baixando direto...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri 'https://nodejs.org/dist/v20.18.1/node-v20.18.1-x64.msi' -OutFile '%TEMP%\node.msi'; Start-Process msiexec -ArgumentList '/i','%TEMP%\node.msi','/qn','/norestart' -Wait"
  )
  where node >nul 2>nul
  if errorlevel 1 (
    echo      Node instalado, mas a janela precisa ser reaberta para o PATH valer.
    echo      Feche este terminal e rode o INSTALAR.bat de novo.
    pause & exit /b 1
  )
) else (
  echo [1/6] Node ok
)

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
REM 3) dependencias (opcional: playwright para multi-perfil)
REM ---------------------------------------------------------------
echo [3/6] Dependencias ^(playwright e opcional^)...
pushd "%SRC%"
call npm install --no-audit --no-fund >nul 2>nul
popd

REM ---------------------------------------------------------------
REM 4) Cloudflare WARP (cloudflare one client)
REM ---------------------------------------------------------------
set "WARP_OK="
if exist "%ProgramFiles%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"
set "PF86=%ProgramFiles(x86)%"
if exist "%PF86%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"
if exist "%ProgramData%\Cloudflare\Cloudflare WARP\warp-cli.exe" set "WARP_OK=1"
if defined WARP_OK (
  echo [4/6] Cloudflare WARP ja instalado
) else (
  echo [4/6] Baixando e instalando Cloudflare WARP...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -Uri '%WARP_MSI%' -OutFile '%WARP_LOCAL%' -UseBasicParsing } catch { exit 1 }"
  if errorlevel 1 (
    echo      falha ao baixar o WARP MSI ^(pode seguir sem ele^)
  ) else (
    msiexec /i "%WARP_LOCAL%" /qn /norestart
    echo      WARP instalado ^(precisa de admin para ativar depois^)
  )
)

REM ---------------------------------------------------------------
REM 5) atalho na Area de Trabalho
REM ---------------------------------------------------------------
echo [5/6] Criando atalho na Area de Trabalho...
set "DESKTOP=%USERPROFILE%\Desktop"
> "%DESKTOP%\M-todo.bat" echo @echo off
>> "%DESKTOP%\M-todo.bat" echo title M-todo · claude-infinity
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
