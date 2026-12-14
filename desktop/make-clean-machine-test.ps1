param(
    [string]$ReleaseDir = '',
    [string]$OutFile = '',
    [string]$TemplatePath = '',
    [string]$ScriptsDir = ''
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot

$resolvedReleaseDir = if ($ReleaseDir) {
    [System.IO.Path]::GetFullPath($ReleaseDir)
} else {
    Join-Path $project 'output\release'
}

$resolvedTemplate = if ($TemplatePath) {
    [System.IO.Path]::GetFullPath($TemplatePath)
} else {
    Join-Path $project 'test\clean-machine\jackalope-clean.wsb'
}

$resolvedScriptsDir = if ($ScriptsDir) {
    [System.IO.Path]::GetFullPath($ScriptsDir)
} else {
    Join-Path $project 'test\clean-machine'
}

$resolvedOutFile = if ($OutFile) {
    [System.IO.Path]::GetFullPath($OutFile)
} else {
    Join-Path $env:TEMP 'jackalope-clean.wsb'
}

if (-not (Test-Path -LiteralPath $resolvedTemplate)) {
    throw "Windows Sandbox template not found: $resolvedTemplate"
}

if (-not (Test-Path -LiteralPath (Join-Path $resolvedScriptsDir 'sandbox-setup.ps1'))) {
    throw "Sandbox setup script not found in: $resolvedScriptsDir"
}

if (-not (Test-Path -LiteralPath $resolvedReleaseDir)) {
    throw "Release folder not found: $resolvedReleaseDir. Run 'pwsh -NoProfile -File desktop\package-release.ps1' first."
}

$zip = Get-ChildItem -LiteralPath $resolvedReleaseDir -Filter 'jackalope-*.zip' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 1

if (-not $zip) {
    throw "No jackalope-*.zip found in $resolvedReleaseDir. Run 'pwsh -NoProfile -File desktop\package-release.ps1' first."
}

$templateContent = Get-Content -Raw -LiteralPath $resolvedTemplate
if ($templateContent -notmatch '__JACKALOPE_RELEASE_DIR__' -or $templateContent -notmatch '__JACKALOPE_SCRIPTS_DIR__') {
    throw "Template $resolvedTemplate is missing required placeholder tokens (__JACKALOPE_RELEASE_DIR__ and __JACKALOPE_SCRIPTS_DIR__)."
}

$escapedRelease = [System.Security.SecurityElement]::Escape($resolvedReleaseDir)
$escapedScripts = [System.Security.SecurityElement]::Escape($resolvedScriptsDir)

$finalContent = $templateContent.Replace('__JACKALOPE_RELEASE_DIR__', $escapedRelease).Replace('__JACKALOPE_SCRIPTS_DIR__', $escapedScripts)

# Validate XML before writing
[void][xml]$finalContent

$outParent = Split-Path -Parent $resolvedOutFile
if ($outParent -and -not (Test-Path -LiteralPath $outParent)) {
    New-Item -ItemType Directory -Path $outParent -Force | Out-Null
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($resolvedOutFile, $finalContent, $utf8NoBom)

Write-Output "Windows Sandbox config ready: $resolvedOutFile"
Write-Output "Mapped release folder (read-only): $resolvedReleaseDir (ZIP: $($zip.Name))"
Write-Output "Double-click $resolvedOutFile to launch the clean-machine test."
