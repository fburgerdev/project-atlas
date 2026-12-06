# Switches the laptop's Hestia from the old checkout (C:\Users\Florian\app-ai) to this repo.
#   powershell -ExecutionPolicy Bypass -File scripts\hestia-takeover.ps1
# Run it when no turn is working: stopping Hestia cuts off what runs (it carries on after the restart).
# Same data folder, same port 4317, real Claude: only the code comes from apps\hestia here.
# Undo: run C:\Users\Florian\app-ai\deploy\windows\install-autostart.cmd (it points the autostart back).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# The clone follows GitHub's main exactly (a local-only merge would stop the app's own `git pull --ff-only`).
git -C $root fetch -q origin
git -C $root reset -q --hard origin/main
"clone is on $(git -C $root rev-parse --short HEAD)"

# The test copy (ports 5xxx) goes away; the old Hestia is stopped by its port.
$dev = Join-Path $PSScriptRoot 'dev-stop.ps1'
if (Test-Path $dev) { & $dev | Out-Null }
$c = Get-NetTCPConnection -LocalPort 4317 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($c) { Stop-Process -Id $c.OwningProcess -Force; "stopped the old Hestia on 4317"; Start-Sleep -Seconds 2 }

# Installs the autostart entry for this repo's run.cmd and starts it now.
Start-Process -FilePath (Join-Path $root 'apps\hestia\deploy\windows\install-autostart.cmd') -WorkingDirectory $root
"started from $root\apps\hestia, at http://localhost:4317 in a few seconds (startup.txt in %LOCALAPPDATA%\app-ai says why if not)"

