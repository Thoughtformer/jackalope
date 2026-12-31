param(
    [string]$OutputDir = '',
    [string]$NodeRuntimeConfig = '',
    [string]$NodeArchivePath = '',
    [string]$NodeCacheDir = '',
    [string]$PowerShellRuntimeConfig = '',
    [string]$PowerShellArchivePath = '',
    [string]$PowerShellCacheDir = ''
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$prebuiltExe = Join-Path $project 'output\desktop\Jackalope.Desktop.exe'
$desktopExe = $null
$desktopBinDir = Join-Path $project 'output\desktop'
$tempBuildDir = $null
$isLocked = $false
if (Test-Path -LiteralPath $prebuiltExe) {
    try {
        $lockStream = [System.IO.File]::Open($prebuiltExe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $lockStream.Close()
    } catch {
        $isLocked = $true
    }
}
if ($isLocked) {
    $tempBuildDir = Join-Path ([System.IO.Path]::GetTempPath()) ("jackalope-pkg-bin-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tempBuildDir | Out-Null
    Write-Warning "Jackalope is running; compiling fresh Jackalope.Desktop.exe into temp staging folder."
    $desktopExe = & (Join-Path $PSScriptRoot 'build.ps1') -OutExe (Join-Path $tempBuildDir 'Jackalope.Desktop.exe')
    $desktopBinDir = $tempBuildDir
} else {
    $desktopExe = & (Join-Path $PSScriptRoot 'build.ps1')
    $desktopBinDir = Split-Path -Parent $desktopExe
}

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
$handbookSrc = Join-Path $project 'docs\AGENT-HANDBOOK.md'
if (Test-Path -LiteralPath $handbookSrc) {
    Copy-Item -LiteralPath $handbookSrc -Destination (Join-Path $stage 'JACKALOPE-AGENT-HANDBOOK.md') -Force
}

# Ship default icon + compiled host binary and WebView2 runtime DLLs at the release root
Copy-Item -Path (Join-Path $PSScriptRoot 'jackalope.ico') -Destination (Join-Path $stage 'desktop') -Force
Copy-Item -LiteralPath $desktopExe -Destination (Join-Path $stage 'Jackalope.Desktop.exe') -Force
foreach ($binName in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
    $srcBin = Join-Path $desktopBinDir $binName
    if (Test-Path -LiteralPath $srcBin) {
        Copy-Item -LiteralPath $srcBin -Destination (Join-Path $stage $binName) -Force
    }
}
if ($tempBuildDir -and (Test-Path -LiteralPath $tempBuildDir)) {
    Remove-Item -LiteralPath $tempBuildDir -Recurse -Force -ErrorAction SilentlyContinue
}

# Bundle pinned Node.js runtime (verified against SHA-256) into runtime\node
. (Join-Path $PSScriptRoot 'node-runtime-verify.ps1')
$resolvedNodeConfig = if ($NodeRuntimeConfig) { $NodeRuntimeConfig } else { Join-Path $PSScriptRoot 'node-runtime.json' }
$nodeArchive = Get-NodeRuntimeArchive -ConfigPath $resolvedNodeConfig -CacheDir $NodeCacheDir -LocalArchivePath $NodeArchivePath
Expand-NodeRuntime -ArchivePath $nodeArchive -DestinationDir (Join-Path $stage 'runtime\node')

# Bundle Microsoft's pinned portable PowerShell and its notices.
. (Join-Path $PSScriptRoot 'powershell-runtime-verify.ps1')
$resolvedPowerShellConfig = if ($PowerShellRuntimeConfig) { $PowerShellRuntimeConfig } else { Join-Path $PSScriptRoot 'powershell-runtime.json' }
$powerShellArchive = Get-PowerShellRuntimeArchive -ConfigPath $resolvedPowerShellConfig -CacheDir $PowerShellCacheDir -LocalArchivePath $PowerShellArchivePath
Expand-PowerShellRuntime -ArchivePath $powerShellArchive -DestinationDir (Join-Path $stage 'runtime\pwsh')

$stagePrefix = [IO.Path]::GetFullPath($stage).TrimEnd('\') + '\'
$files = @(Get-ChildItem -LiteralPath $stage -File -Recurse | ForEach-Object {
    $_.FullName.Substring($stagePrefix.Length).Replace('\', '/')
} | Sort-Object)
if ($files | Where-Object { $_ -match '(^|/)\.jackalope(/|$)' }) { throw 'Release bundle must not contain .jackalope.' }
$manifest = @{ version = $version; files = $files } | ConvertTo-Json -Depth 3
[IO.File]::WriteAllText((Join-Path $stage 'release-manifest.json'), $manifest, [Text.UTF8Encoding]::new($false))

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zipPath -CompressionLevel Optimal
$info = Get-Item -LiteralPath $zipPath
Write-Output ("Release bundle ready: " + $info.FullName + " (" + [Math]::Round($info.Length / 1MB, 2) + " MB)")
