# Removes Atlas's autostart and shortcuts and stops the server listening on port 4700.
# The repo folder and the data in %LOCALAPPDATA%\atlas stay.
Remove-Item -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Startup')) 'Atlas.vbs'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Atlas.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Atlas.lnk')
Get-NetTCPConnection -LocalPort 4700 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
Write-Host 'Atlas removed from login and Start menu.'
