# Resolve the same instance and port as server.mjs.
$data = if ($env:ATLAS_DATA) { [IO.Path]::GetFullPath($env:ATLAS_DATA) } else { Join-Path $env:LOCALAPPDATA 'atlas' }
$configFile = Join-Path $data 'config.json'
$config = if (Test-Path -LiteralPath $configFile) { Get-Content -Raw -LiteralPath $configFile | ConvertFrom-Json }
$name = if ($config.workspace) { ([string]$config.workspace.name).Trim() } else { 'Private' }
if (-not $name -or $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) { throw 'Choose a workspace name suitable for a Windows shortcut.' }
$port = if ($env:ATLAS_PORT) { [int]$env:ATLAS_PORT } elseif ($config.workspace.port) { [int]$config.workspace.port } else { 4700 }
$url = "http://127.0.0.1:$port/"
$shortcutName = "Atlas ($name).lnk"
$startupName = if ($config.workspace -or $env:ATLAS_DATA) { "Atlas ($name).vbs" } else { 'Atlas.vbs' }
