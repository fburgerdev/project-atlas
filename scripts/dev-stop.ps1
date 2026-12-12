# Stop only this checkout's dev process tree. A port may belong to another workspace.
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $root '.dev-data\dev.pid'
if (Test-Path $pidFile) {
  $id = [int](Get-Content $pidFile)
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  $script = Join-Path $PSScriptRoot 'dev.mjs'
  if ($proc -and $proc.Name -eq 'node.exe' -and $proc.CommandLine.Contains($script)) {
    taskkill.exe /PID $id /T /F
    if ($LASTEXITCODE -ne 0) { throw "Could not stop dev.mjs ($id)" }
  }
  Remove-Item $pidFile -Force
}
