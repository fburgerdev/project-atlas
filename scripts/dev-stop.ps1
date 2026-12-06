# Stops what scripts\dev-start.ps1 started: the apps by their dev ports, then dev.mjs by its pid.
# Never by name: the live apps are node.exe too.
$root = Split-Path -Parent $PSScriptRoot
foreach ($port in 5317, 5700, 5950, 5720, 5800) {
  $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; "stopped the app on $port" }
}
$pidFile = Join-Path $root '.dev-data\dev.pid'
if (Test-Path $pidFile) {
  $id = [int](Get-Content $pidFile)
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  if ($proc -and $proc.CommandLine -match 'dev\.mjs') { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue; "stopped dev.mjs ($id)" }
  Remove-Item $pidFile -Force
}
