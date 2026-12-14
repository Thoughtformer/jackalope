param(
    [string]$OutputDir = ''
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$prebuiltExe = Join-Path $project 'output\desktop\Jackalope.Desktop.exe'
$desktopExe = $null
if (Test-Path -LiteralPath $prebuiltExe) {
    $isLocked = $false
    try {
        $lockStream = [System.IO.File]::Open($prebuiltExe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $lockStream.Close()
    } catch {
        $isLocked = $true
    }
    if ($isLocked) {
        $exeTime = (Get-Item -LiteralPath $prebuiltExe).LastWriteTimeUtc
        $inputs = @('WorkbenchHost.cs', 'WindowChromeHitTest.cs', 'ThemedIcon.cs', 'jackalope.ico') |
            ForEach-Object { Join-Path $PSScriptRoot $_ } |
            Where-Object { Test-Path -LiteralPath $_ }
        $newestInput = ($inputs | ForEach-Object { (Get-Item -LiteralPath $_).LastWriteTimeUtc } | Sort-Object -Descending | Select-Object -First 1)
        if (-not $newestInput -or $exeTime -ge $newestInput) {
            Write-Warning "Jackalope is running; reusing up-to-date $prebuiltExe."
            $desktopExe = $prebuiltExe
        }
    }
}
if (-not $desktopExe) {
    $desktopExe = & (Join-Path $PSScriptRoot 'build.ps1')
}
$desktopBinDir = Split-Path -Parent $desktopExe

$pkgPath = Join-Path $project 'package.json'
$pkg = Get-Content -Raw -LiteralPath $pkgPath | ConvertFrom-Json
$version = [string]$pkg.version
if (-not $version) { throw "Missing version in $pkgPath" }

$releaseRoot = if ($OutputDir) { $OutputDir } else { Join-Path $project 'output\release' }
$stage = Join-Path $releaseRoot 'jackalope-win-x64'
$zipPath = Join-Path $releaseRoot "jackalope-v$version-win-x64.zip"

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage 'desktop') | Out-Null

# Core runtime files (includes src/themed-icon.mjs, zero repo/git/build.ps1 dependency at runtime)
Copy-Item -Path (Join-Path $project 'package.json'), (Join-Path $project 'README.md'), (Join-Path $project 'LICENSE'), (Join-Path $project 'THIRD_PARTY_NOTICES.md') -Destination $stage -Force
Copy-Item -Path (Join-Path $project 'src') -Destination $stage -Recurse -Force
Copy-Item -Path (Join-Path $project 'public') -Destination $stage -Recurse -Force
if (Test-Path -LiteralPath (Join-Path $project 'bin')) {
    Copy-Item -Path (Join-Path $project 'bin') -Destination $stage -Recurse -Force
}
if (Test-Path -LiteralPath (Join-Path $project 'agents')) {
    Copy-Item -Path (Join-Path $project 'agents') -Destination $stage -Recurse -Force
}
if (Test-Path -LiteralPath (Join-Path $project 'kit')) {
    Copy-Item -Path (Join-Path $project 'kit') -Destination $stage -Recurse -Force
}
if (Test-Path -LiteralPath (Join-Path $project 'browser-skin')) {
    Copy-Item -Path (Join-Path $project 'browser-skin') -Destination $stage -Recurse -Force
    Remove-Item -Path (Join-Path $stage 'browser-skin\.agent'), (Join-Path $stage 'browser-skin\assets'), (Join-Path $stage 'browser-skin\agents.md') -Recurse -Force -ErrorAction SilentlyContinue
    Get-ChildItem -Path (Join-Path $stage 'browser-skin') -Filter '*.jpg' -File -ErrorAction SilentlyContinue | Remove-Item -Force
}
if (Test-Path -LiteralPath (Join-Path $project 'docs')) {
    Copy-Item -Path (Join-Path $project 'docs') -Destination $stage -Recurse -Force
}

# Ship default icon + compiled host binary and WebView2 runtime DLLs at the release root
Copy-Item -Path (Join-Path $PSScriptRoot 'jackalope.ico') -Destination (Join-Path $stage 'desktop') -Force
foreach ($binName in @('Jackalope.Desktop.exe', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
    $srcBin = Join-Path $desktopBinDir $binName
    if (Test-Path -LiteralPath $srcBin) {
        Copy-Item -LiteralPath $srcBin -Destination (Join-Path $stage $binName) -Force
    }
}

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zipPath -CompressionLevel Optimal
$info = Get-Item -LiteralPath $zipPath
Write-Output ("Release bundle ready: " + $info.FullName + " (" + [Math]::Round($info.Length / 1MB, 2) + " MB)")
