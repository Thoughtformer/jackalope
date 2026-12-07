$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$desktopExe = & (Join-Path $PSScriptRoot 'build.ps1')
$releaseId = Split-Path -Leaf (Split-Path -Parent $desktopExe)

$releaseRoot = Join-Path $project 'output\release'
$stage = Join-Path $releaseRoot 'jackalope-win-x64'
$zipPath = Join-Path $releaseRoot 'jackalope-win-x64.zip'

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage 'desktop'), (Join-Path $stage "output\desktop\$releaseId") | Out-Null

# Core runtime files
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

# Desktop launcher + compiled host binary (self-launching at release root with zero console flash)
Copy-Item -Path (Join-Path $PSScriptRoot 'Open JACKALOPE.ps1'), (Join-Path $PSScriptRoot 'build.ps1'), (Join-Path $PSScriptRoot 'WorkbenchHost.cs'), (Join-Path $PSScriptRoot 'jackalope.ico') -Destination (Join-Path $stage 'desktop') -Force
Copy-Item -Path (Join-Path (Split-Path -Parent $desktopExe) '*') -Destination $stage -Force
Copy-Item -Path (Join-Path (Split-Path -Parent $desktopExe) '*') -Destination (Join-Path $stage "output\desktop\$releaseId") -Force
Set-Content -LiteralPath (Join-Path $stage 'output\desktop\current.txt') -Value $releaseId -NoNewline

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zipPath -CompressionLevel Optimal
$info = Get-Item -LiteralPath $zipPath
Write-Output ("Release bundle ready: " + $info.FullName + " (" + [Math]::Round($info.Length / 1MB, 2) + " MB)")
