param([int]$Port = 0)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $project 'output/desktop'
$current = Join-Path $desktop 'current.txt'
$release = if (Test-Path -LiteralPath $current) { Get-Content -Raw -LiteralPath $current }
$app = if ($release -match '^\d{17}$') { Join-Path $desktop "$release/Jackalope.Desktop.exe" }
if (-not $app -or -not (Test-Path -LiteralPath $app) -or
    (Get-Item -LiteralPath $app).LastWriteTimeUtc -lt (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'WorkbenchHost.cs')).LastWriteTimeUtc) {
    $app = & (Join-Path $PSScriptRoot 'build.ps1')
}

if ($Port -eq 0) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    try { $listener.Start(); $Port = $listener.LocalEndpoint.Port }
    finally { $listener.Stop() }
}
$origin = "http://127.0.0.1:$Port/"
if (-not $env:JACKALOPE_API_TOKEN) { $env:JACKALOPE_API_TOKEN = [guid]::NewGuid().ToString('N') }
$node = (Get-Command node.exe).Source
$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $node
$psi.Arguments = '--input-type=module -e "import { startWorkspace } from ''./src/server.mjs''; await startWorkspace({ port: ' + $Port + ' });"'
$psi.WorkingDirectory = $project
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$server = [System.Diagnostics.Process]::Start($psi)
try {
    try { $server.StandardInput.Close() } catch {}
    $server.BeginOutputReadLine()
    $server.BeginErrorReadLine()
    $status = $null
    for ($attempt = 0; $attempt -lt 20 -and -not $status; $attempt++) {
        if ($server.HasExited) { throw 'JACKALOPE server could not start.' }
        Start-Sleep -Milliseconds 250
        try { $status = Invoke-WebRequest -Uri $origin -TimeoutSec 2 } catch {}
    }
    if (-not $status -or $status.Content -notmatch 'workbench-panes') { throw "JACKALOPE is unavailable at $origin" }
    $window = Start-Process -FilePath $app -ArgumentList $origin, ('"' + $project + '"') -WorkingDirectory $project -PassThru
    $window.WaitForExit()
} finally {
    if (-not $server.HasExited) { Stop-Process -Id $server.Id }
}
