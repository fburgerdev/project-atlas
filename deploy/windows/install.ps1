# Installs Atlas on this Windows machine: starts at login (hidden), and gets a Start-menu and desktop
# entry that opens it in its own window. Run from the repo folder: powershell -File deploy\windows\install.ps1
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$run = Join-Path $repo 'deploy\windows\run.cmd'
$url = 'http://127.0.0.1:4700/'
$icon = Join-Path $repo 'public\icon.ico'

# Start at login, without a window
$startup = [Environment]::GetFolderPath('Startup')
$vbs = Join-Path $startup 'Atlas.vbs'
Set-Content -Encoding ASCII -Path $vbs -Value "CreateObject(""WScript.Shell"").Run """"""$run"""""", 0, False"

# Shortcuts that open Atlas in its own Edge window
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Atlas.lnk'))
  $lnk.TargetPath = $edge
  $lnk.Arguments = "--app=$url"
  $lnk.Description = 'Atlas: devices, connections and apps'
  if (Test-Path $icon) { $lnk.IconLocation = "$icon,0" }
  $lnk.Save()
}

# Start it now
Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbs`""
Write-Host "Atlas installed from $repo; it runs on $url"
