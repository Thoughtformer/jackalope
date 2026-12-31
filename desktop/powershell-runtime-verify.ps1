function Get-PowerShellRuntimeArchive {
    param(
        [Parameter(Mandatory = $true)][string]$ConfigPath,
        [string]$CacheDir = '',
        [string]$LocalArchivePath = ''
    )
    $cfg = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json
    $version = [string]$cfg.version
    $url = [string]$cfg.url
    $sha256 = [string]$cfg.sha256
    if (-not $version -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid PowerShell runtime version.' }
    if (-not $sha256 -or $sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'Invalid PowerShell runtime SHA-256.' }
    if ($LocalArchivePath) {
        [void](Test-FileSha256 -Path $LocalArchivePath -ExpectedSha256 $sha256)
        return [IO.Path]::GetFullPath($LocalArchivePath)
    }
    if (-not $url) { throw 'Missing PowerShell runtime URL.' }
    if (-not $CacheDir) {
        $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
        if (-not $localAppData) { $localAppData = $env:LOCALAPPDATA }
        if (-not $localAppData) { $localAppData = $env:TEMP }
        $CacheDir = Join-Path $localAppData 'Jackalope\build-cache'
    }
    New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null
    $cachedPath = Join-Path $CacheDir "PowerShell-$version-win-x64.zip"
    if (Test-Path -LiteralPath $cachedPath) {
        try {
            [void](Test-FileSha256 -Path $cachedPath -ExpectedSha256 $sha256)
            return $cachedPath
        } catch { Remove-Item -LiteralPath $cachedPath -Force -ErrorAction SilentlyContinue }
    }
    $tempPath = "$cachedPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        Invoke-WebRequest -Uri $url -OutFile $tempPath -TimeoutSec 240
        [void](Test-FileSha256 -Path $tempPath -ExpectedSha256 $sha256)
        Move-Item -LiteralPath $tempPath -Destination $cachedPath -Force
        return $cachedPath
    } catch {
        Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
        throw
    }
}

function Expand-PowerShellRuntime {
    param(
        [Parameter(Mandatory = $true)][string]$ArchivePath,
        [Parameter(Mandatory = $true)][string]$DestinationDir
    )
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $DestinationDir -Force
    foreach ($name in @('pwsh.exe', 'LICENSE.txt', 'ThirdPartyNotices.txt')) {
        if (-not (Test-Path -LiteralPath (Join-Path $DestinationDir $name) -PathType Leaf)) {
            throw "Extracted PowerShell runtime is missing $name."
        }
    }
}
