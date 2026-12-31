param([int]$Port = 0)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$appUserModelId = 'Thoughtformer.Jackalope.Desktop'
$desktop = Join-Path $project 'output/desktop'
$app = Join-Path $desktop 'Jackalope.Desktop.exe'
$hostSource = Join-Path $PSScriptRoot 'WorkbenchHost.cs'
$hitTestSource = Join-Path $PSScriptRoot 'WindowChromeHitTest.cs'
$themedIconSource = Join-Path $PSScriptRoot 'ThemedIcon.cs'
$nodeRuntimeSource = Join-Path $PSScriptRoot 'NodeRuntime.cs'
$updateApplySource = Join-Path $PSScriptRoot 'UpdateApply.cs'
$latestSourceUtc = (Get-Item -LiteralPath $hostSource).LastWriteTimeUtc
foreach ($extra in @($hitTestSource, $themedIconSource, $nodeRuntimeSource, $updateApplySource, (Join-Path $PSScriptRoot 'ChatProcess.cs'))) {
    if (Test-Path -LiteralPath $extra) {
        $u = (Get-Item -LiteralPath $extra).LastWriteTimeUtc
        if ($u -gt $latestSourceUtc) { $latestSourceUtc = $u }
    }
}
if (-not (Test-Path -LiteralPath $app) -or (Get-Item -LiteralPath $app).LastWriteTimeUtc -lt $latestSourceUtc) {
    $app = & (Join-Path $PSScriptRoot 'build.ps1')
}

. (Join-Path $PSScriptRoot 'repair-taskbar-pin.ps1')
$icon = Join-Path $PSScriptRoot 'jackalope.ico'
$iconLocation = Resolve-ThemedIconLocation -ProjectRoot $project -FallbackIcon $icon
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
$bootFile = Join-Path ([System.IO.Path]::GetTempPath()) ('jackalope-bootstrap-' + $Port + '-' + [guid]::NewGuid().ToString('N') + '.txt')
$psi.Arguments = '--input-type=module -e "import { writeFileSync } from ''node:fs''; import { startWorkspace } from ''./src/server.mjs''; const workspace = await startWorkspace({ port: ' + $Port + ' }); writeFileSync(process.env.JACKALOPE_BOOTSTRAP_FILE, workspace.bootstrapUrl);"'
$psi.WorkingDirectory = $project
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.Environment['JACKALOPE_BOOTSTRAP_FILE'] = $bootFile
$server = [System.Diagnostics.Process]::Start($psi)
try {
    try { $server.StandardInput.Close() } catch {}
    $stdoutDrain = $server.StandardOutput.ReadToEndAsync()
    $stderrDrain = $server.StandardError.ReadToEndAsync()
    $status = $null
    for ($attempt = 0; $attempt -lt 80 -and -not $status; $attempt++) {
        if ($server.HasExited) { throw 'JACKALOPE server could not start.' }
        Start-Sleep -Milliseconds 250
        try { $status = Invoke-WebRequest -Uri $origin -TimeoutSec 2 } catch {}
    }
    if (-not $status -or $status.Content -notmatch 'workbench-panes') { throw "JACKALOPE is unavailable at $origin" }
    $bootstrapUrl = $null
    for ($attempt = 0; $attempt -lt 40 -and -not $bootstrapUrl; $attempt++) {
        if ($server.HasExited) { throw 'JACKALOPE server could not start.' }
        if (Test-Path -LiteralPath $bootFile) {
            $bootstrapUrl = (Get-Content -LiteralPath $bootFile -Raw).Trim()
        }
        if (-not $bootstrapUrl) { Start-Sleep -Milliseconds 50 }
    }
    if (-not $bootstrapUrl) { throw 'JACKALOPE bootstrap URL was not written.' }
    $env:JACKALOPE_BOOTSTRAP_URL = $bootstrapUrl
    $window = Start-Process -FilePath $app -ArgumentList $origin, ('"' + $project + '"') -WorkingDirectory $project -PassThru
    $window.WaitForExit()
} finally {
    if (-not $server.HasExited) { Stop-Process -Id $server.Id }
    Remove-Item -LiteralPath $bootFile -Force -ErrorAction SilentlyContinue
}
