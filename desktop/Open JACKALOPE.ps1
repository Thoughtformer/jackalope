param([int]$Port = 0)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$appUserModelId = 'Thoughtformer.Jackalope.Desktop'
$desktop = Join-Path $project 'output/desktop'
$app = Join-Path $desktop 'Jackalope.Desktop.exe'
$hostSource = Join-Path $PSScriptRoot 'WorkbenchHost.cs'
$hitTestSource = Join-Path $PSScriptRoot 'WindowChromeHitTest.cs'
$latestSourceUtc = (Get-Item -LiteralPath $hostSource).LastWriteTimeUtc
if (Test-Path -LiteralPath $hitTestSource) {
    $htUtc = (Get-Item -LiteralPath $hitTestSource).LastWriteTimeUtc
    if ($htUtc -gt $latestSourceUtc) { $latestSourceUtc = $htUtc }
}
if (-not (Test-Path -LiteralPath $app) -or (Get-Item -LiteralPath $app).LastWriteTimeUtc -lt $latestSourceUtc) {
    $app = & (Join-Path $PSScriptRoot 'build.ps1')
}

. (Join-Path $PSScriptRoot 'repair-taskbar-pin.ps1')
$themeIco = Join-Path $project '.jackalope\app-theme.ico'
$icon = Join-Path $PSScriptRoot 'jackalope.ico'
$iconLocation = if (Test-Path -LiteralPath $themeIco) { "$themeIco,0" } elseif (Test-Path -LiteralPath $icon) { "$icon,0" } else { '' }
try {
    [void](Repair-JackalopeTaskbarPins -ProjectRoot $project -StableExe $app -IconLocation $iconLocation -AppUserModelId $appUserModelId)
} catch {}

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
