# Starts `node scripts/dev.mjs` without a window, next to the live apps.
#   powershell -ExecutionPolicy Bypass -File scripts\dev-start.ps1 [apps...]
# Output goes to .dev-data\dev-run.log; scripts\dev-stop.ps1 stops it again.
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $root '.dev-data'
New-Item -ItemType Directory -Force $data | Out-Null
& (Join-Path $PSScriptRoot 'dev-stop.ps1') | Out-Null
$log = Join-Path $data 'dev-run.log'
$err = Join-Path $data 'dev-run.err.log'
$argList = @('"' + (Join-Path $PSScriptRoot 'dev.mjs') + '"') + $args
$p = Start-Process -FilePath 'node' -ArgumentList $argList -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
Set-Content -Path (Join-Path $data 'dev.pid') -Value $p.Id -Encoding ascii
"started (pid $($p.Id)), log in $log"
