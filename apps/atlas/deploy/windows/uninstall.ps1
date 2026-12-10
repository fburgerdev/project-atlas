# Removes Atlas's autostart and shortcuts and stops the server listening on port 4700.
# The repo folder and the data in %LOCALAPPDATA%\atlas stay.
. "$PSScriptRoot\workspace.ps1"
Remove-Item -ErrorAction SilentlyContinue -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) $startupName),
  (Join-Path ([Environment]::GetFolderPath('Programs')) $shortcutName),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) $shortcutName)
$running = try { Invoke-RestMethod -Uri "${url}api/workspace" -TimeoutSec 2 } catch { $null }
if ($running.root -eq $data -and $running.name -eq $name) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
}
Write-Host 'Atlas removed from login and Start menu.'
