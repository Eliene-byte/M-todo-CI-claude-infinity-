@echo off
title M-TODO - claude-infinity
cd /d "%~dp0"
if exist "M-TODO.bat" (
  call "M-TODO.bat"
) else (
  echo M-TODO.bat nao encontrado nesta pasta.
  cmd /k
)
