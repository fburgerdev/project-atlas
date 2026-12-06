# Installs the packaged browser for the current user and adds a Start menu
# shortcut. Run through `npm run install-local`, which packages it first.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'dist\Browser-win32-x64'
$target = Join-Path $env:LOCALAPPDATA 'Programs\app-browser'

if (Get-Process -Name 'Browser' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$target*" }) {
  throw 'The browser is running. Close it, then run this again.'
}
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
Copy-Item -Recurse $source $target

$shell = New-Object -ComObject WScript.Shell
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Browser.lnk'
$link = $shell.CreateShortcut($startMenu)
$link.TargetPath = Join-Path $target 'Browser.exe'
$link.WorkingDirectory = $target
$link.Description = 'Browser (app-browser)'
$link.Save()
Write-Output "Installed to $target, Start menu shortcut: Browser"
