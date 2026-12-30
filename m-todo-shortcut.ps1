# m-todo-shortcut.ps1 — cria o atalho na Area de Trabalho
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$cmd = Join-Path $root 'm-todo.cmd'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'M-todo.lnk'
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $cmd
$s.WorkingDirectory = $root
$s.IconLocation = "$env:SystemRoot\System32\shell32.dll,14"
$s.Description = 'M-todo · claude-infinity'
$s.WindowStyle = 1
$s.Save()
Write-Host "atalho criado: $lnk"
