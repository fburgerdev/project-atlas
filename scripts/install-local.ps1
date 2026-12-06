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

# Windows keeps the icon of a shortcut by its path, so a changed icon under the same
# path can stay old in the taskbar and Start menu. The icon file is named by its content:
# a new icon is a new path, and Windows reads it afresh.
$ico = Join-Path $root 'assets\icon.ico'
$hash = (Get-FileHash $ico -Algorithm SHA1).Hash.Substring(0, 8).ToLower()
$iconDir = Join-Path $target 'icons'
New-Item -ItemType Directory -Force $iconDir | Out-Null
$icon = Join-Path $iconDir "browser-$hash.ico"
Copy-Item $ico $icon

$shell = New-Object -ComObject WScript.Shell
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Browser.lnk'
$pinned = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Browser.lnk'
foreach ($path in @($startMenu, $pinned)) {
  if (($path -eq $pinned) -and -not (Test-Path $path)) { continue }
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = Join-Path $target 'Browser.exe'
  $link.WorkingDirectory = $target
  $link.Description = 'Browser (app-browser)'
  $link.IconLocation = "$icon,0"
  $link.Save()
}
ie4uinit.exe -show
Write-Output "Installed to $target, icon $icon, Start menu shortcut: Browser"
