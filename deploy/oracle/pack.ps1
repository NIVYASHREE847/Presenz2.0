# Packs the server for upload to the Oracle Cloud machine.
# Run in PowerShell from anywhere:
#   powershell -ExecutionPolicy Bypass -File "<project folder>\deploy\oracle\pack.ps1"
# It makes the folder deploy\oracle\upload with:
#   presenz-server.tar.gz  the server code (no database, no .env, no test files)
#   setup.sh               the install / update script
#   presenz.env            your settings from server\.env (used only on the first install)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $here)
$server = Join-Path $root 'server'
$out = Join-Path $here 'upload'

if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force $out | Out-Null

tar -czf (Join-Path $out 'presenz-server.tar.gz') -C $server --exclude './data' --exclude './.env' --exclude './test' .
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }

# setup.sh must have Linux line endings
$text = [IO.File]::ReadAllText((Join-Path $here 'setup.sh')) -replace "`r`n", "`n"
[IO.File]::WriteAllText((Join-Path $out 'setup.sh'), $text, (New-Object Text.UTF8Encoding($false)))

$envFile = Join-Path $server '.env'
if (Test-Path $envFile) { Copy-Item $envFile (Join-Path $out 'presenz.env') }

$size = [math]::Round((Get-Item (Join-Path $out 'presenz-server.tar.gz')).Length / 1MB, 1)
Write-Host ''
Write-Host "Ready: $out  (code: $size MB)"
Write-Host 'Next, upload it (replace the key path and the IP address):'
Write-Host "  scp -i `"`$HOME\.ssh\presenz.key`" -r `"$out`" ubuntu@<PUBLIC-IP>:~/presenz-upload"
