# Points the Start-menu and desktop shortcuts at the current icon. Windows caches a shortcut's icon by its
# file path, so a changed icon.ico at the same path keeps showing the old one. This copies the icon to a
# name carrying its content hash (%LOCALAPPDATA%\atlas\icon-<hash>.ico); a new icon means a new path,
# which Windows has to load fresh. Run by install.ps1 and by run.cmd after each pull; does nothing when
# the shortcuts already point at the current icon.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$src = Join-Path $repo 'public\icon.ico'
if (-not (Test-Path $src)) { return }
. "$PSScriptRoot\workspace.ps1"
New-Item -ItemType Directory -Force $data | Out-Null
$hash = (Get-FileHash $src -Algorithm SHA256).Hash.Substring(0, 8).ToLower()
$icon = Join-Path $data "icon-$hash.ico"
if (-not (Test-Path $icon)) { Copy-Item $src $icon }

$shell = New-Object -ComObject WScript.Shell
$changed = $false
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $path = Join-Path $dir $shortcutName
  $old = Join-Path $dir 'Atlas.lnk'
  if (-not $config.workspace -and -not (Test-Path -LiteralPath $path) -and (Test-Path -LiteralPath $old)) {
    if ($shell.CreateShortcut($old).Arguments -eq "--app=$url") { Move-Item -LiteralPath $old -Destination $path }
  }
  if (-not (Test-Path $path)) { continue }
  $lnk = $shell.CreateShortcut($path)
  if ($lnk.IconLocation -ne "$icon,0") { $lnk.IconLocation = "$icon,0"; $lnk.Save(); $changed = $true }
}

# Old copies go; the current one stays.
Get-ChildItem $data -Filter 'icon-*.ico' | Where-Object { $_.FullName -ne $icon } | Remove-Item -Force -ErrorAction SilentlyContinue
if ($changed) {
  & "$env:SystemRoot\System32\ie4uinit.exe" -show
  Write-Host "Atlas shortcuts now use $icon"
}
