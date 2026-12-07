# Installs the packaged browser (named Odysseus) for the current user and adds a Start
# menu shortcut. Run through `npm run install-local` in apps/odysseus of the project-atlas
# monorepo (C:\Users\Florian\project-atlas\apps\odysseus), which packages it first; run
# directly, it packages by itself when there is no package yet. Every path is taken from
# this script's own folder, so it works from wherever it is called.
# The install folder (Programs\app-browser) and the window's app id (fburgerdev.app-browser,
# set in src/main/main.js) stay what they were before the monorepo, so the taskbar pin and the
# data folder (%APPDATA%\app-browser) carry over.
$ErrorActionPreference = 'Stop'
$name = 'Odysseus'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root "dist\$name-win32-x64"
# The folder keeps the old repo's name, so earlier installs are replaced in place.
$target = Join-Path $env:LOCALAPPDATA 'Programs\app-browser'

if (-not (Test-Path (Join-Path $source "$name.exe"))) {
  Push-Location $root
  try {
    if (-not (Test-Path (Join-Path $root 'node_modules\@electron\packager'))) { npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci failed' } }
    npm run package; if ($LASTEXITCODE) { throw 'packaging failed' }
  } finally { Pop-Location }
}
if (-not (Test-Path (Join-Path $source "$name.exe"))) { throw "No packaged browser at $source" }

# 'Browser' is the exe's name before the rename to Odysseus.
if (Get-Process -Name $name, 'Browser' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$target*" }) {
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

$startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$pinnedDir = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'

# Shortcuts from before the rename: the Start menu one goes, a taskbar pin is renamed.
$oldStart = Join-Path $startMenuDir 'Browser.lnk'
if (Test-Path $oldStart) { Remove-Item -Force $oldStart }
$oldPin = Join-Path $pinnedDir 'Browser.lnk'
$pinned = Join-Path $pinnedDir "$name.lnk"
if ((Test-Path $oldPin) -and -not (Test-Path $pinned)) { Move-Item $oldPin $pinned }

$shell = New-Object -ComObject WScript.Shell
$startMenu = Join-Path $startMenuDir "$name.lnk"
foreach ($path in @($startMenu, $pinned)) {
  if (($path -eq $pinned) -and -not (Test-Path $path)) { continue }
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = Join-Path $target "$name.exe"
  $link.WorkingDirectory = $target
  $link.Description = "$name (app-browser)"
  $link.IconLocation = "$icon,0"
  $link.Save()
}
ie4uinit.exe -show
Write-Output "Installed to $target, icon $icon, Start menu shortcut: $name"
