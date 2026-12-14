function Test-FileSha256 {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $false)][AllowEmptyString()][string]$ExpectedSha256
    )

    $expected = if ($null -eq $ExpectedSha256) { '' } else { $ExpectedSha256.Trim().ToLowerInvariant() }
    if (-not $expected -or $expected -notmatch '^[0-9a-f]{64}$') {
        throw "Expected SHA-256 hash is missing or invalid for $Path."
    }
    if (-not (Test-Path -LiteralPath $Path)) {
        throw "File not found for SHA-256 verification: $Path"
    }

    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) {
        throw "SHA-256 mismatch for $Path. Expected $expected, got $actual."
    }
    return $true
}

function Get-NodeRuntimeArchive {
    param(
        [Parameter(Mandatory = $true)][string]$ConfigPath,
        [string]$CacheDir = '',
        [string]$LocalArchivePath = ''
    )

    if (-not (Test-Path -LiteralPath $ConfigPath)) {
        throw "Node runtime config not found: $ConfigPath"
    }
    $cfg = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json
    $version = [string]$cfg.version
    $url = [string]$cfg.url
    $sha256 = [string]$cfg.sha256
    if (-not $version) { throw "Missing version in $ConfigPath" }
    if (-not $sha256 -or $sha256.Trim() -notmatch '^[0-9a-fA-F]{64}$') {
        throw "Missing or invalid sha256 in $ConfigPath"
    }

    if ($LocalArchivePath) {
        if (-not (Test-Path -LiteralPath $LocalArchivePath)) {
            throw "Local Node archive not found: $LocalArchivePath"
        }
        [void](Test-FileSha256 -Path $LocalArchivePath -ExpectedSha256 $sha256)
        return [System.IO.Path]::GetFullPath($LocalArchivePath)
    }

    if (-not $url) { throw "Missing url in $ConfigPath" }
    if (-not $CacheDir) {
        $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
        if (-not $localAppData) { $localAppData = $env:LOCALAPPDATA }
        if (-not $localAppData) { $localAppData = $env:TEMP }
        $CacheDir = Join-Path $localAppData 'Jackalope\build-cache'
    }
    New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null

    $archiveName = "node-v$version-win-x64.zip"
    $cachedPath = Join-Path $CacheDir $archiveName

    if (Test-Path -LiteralPath $cachedPath) {
        try {
            [void](Test-FileSha256 -Path $cachedPath -ExpectedSha256 $sha256)
            return $cachedPath
        } catch {
            Remove-Item -LiteralPath $cachedPath -Force -ErrorAction SilentlyContinue
        }
    }

    $tmpPath = "$cachedPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        Invoke-WebRequest -Uri $url -OutFile $tmpPath -TimeoutSec 120
        [void](Test-FileSha256 -Path $tmpPath -ExpectedSha256 $sha256)
        Move-Item -LiteralPath $tmpPath -Destination $cachedPath -Force
        return $cachedPath
    } catch {
        Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
        throw
    }
}

function Expand-NodeRuntime {
    param(
        [Parameter(Mandatory = $true)][string]$ArchivePath,
        [Parameter(Mandatory = $true)][string]$DestinationDir
    )

    if (-not (Test-Path -LiteralPath $ArchivePath)) {
        throw "Node runtime archive not found: $ArchivePath"
    }

    $tempExtract = Join-Path ([System.IO.Path]::GetTempPath()) ("jackalope-node-extract-" + [Guid]::NewGuid().ToString('N'))
    try {
        New-Item -ItemType Directory -Force -Path $tempExtract | Out-Null
        Expand-Archive -LiteralPath $ArchivePath -DestinationPath $tempExtract -Force

        $sourceRoot = $tempExtract
        $topEntries = @(Get-ChildItem -LiteralPath $tempExtract)
        if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer) {
            $sourceRoot = $topEntries[0].FullName
        }

        if (Test-Path -LiteralPath $DestinationDir) {
            Remove-Item -LiteralPath $DestinationDir -Recurse -Force
        }
        New-Item -ItemType Directory -Force -Path $DestinationDir | Out-Null
        Copy-Item -Path (Join-Path $sourceRoot '*') -Destination $DestinationDir -Recurse -Force

        if (-not (Test-Path -LiteralPath (Join-Path $DestinationDir 'node.exe'))) {
            throw "Extracted Node runtime is missing node.exe in $DestinationDir"
        }
        if (-not (Test-Path -LiteralPath (Join-Path $DestinationDir 'LICENSE'))) {
            throw "Extracted Node runtime is missing LICENSE in $DestinationDir"
        }
    } finally {
        Remove-Item -LiteralPath $tempExtract -Recurse -Force -ErrorAction SilentlyContinue
    }
}
