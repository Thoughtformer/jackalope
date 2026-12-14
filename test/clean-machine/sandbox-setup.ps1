# Runs automatically inside Windows Sandbox via LogonCommand.
# Offline setup only: no network calls, no downloads, no credentials, never launches Jackalope.

$ErrorActionPreference = 'Continue'

$downloadsDir = 'C:\Users\WDAGUtilityAccount\Downloads'
$desktopDir = 'C:\Users\WDAGUtilityAccount\Desktop'
$extractDir = Join-Path $desktopDir 'Jackalope Test (v)'
$envReportPath = Join-Path $desktopDir 'environment.txt'

function Get-WindowsVersionSummary {
    try {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
        $cv = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
        $displayVer = if ($cv -and $cv.DisplayVersion) { $cv.DisplayVersion } else { 'unknown' }
        $ubr = if ($cv -and $null -ne $cv.UBR) { ".$($cv.UBR)" } else { '' }
        return "$($os.Caption) | DisplayVersion: $displayVer | Version: $($os.Version)$ubr (Build $($os.BuildNumber))"
    } catch {
        return "$([System.Environment]::OSVersion.VersionString)"
    }
}

function Get-ToolStatus {
    param(
        [Parameter(Mandatory = $true)][string]$Name
    )
    $cmd = Get-Command -Name $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) {
        return "${Name}: not on PATH"
    }
    $ver = ''
    try {
        $out = & $cmd.Source --version 2>&1 | Select-Object -First 1
        if ($null -ne $out) {
            $ver = ([string]$out).Trim()
        }
    } catch {
        $ver = 'version check failed'
    }
    if (-not $ver) { $ver = 'installed (no --version output)' }
    return "${Name}: FOUND ($($cmd.Source)) | version: $ver"
}

function Get-WebView2Status {
    $regPaths = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    )
    foreach ($regPath in $regPaths) {
        if (Test-Path -LiteralPath $regPath) {
            try {
                $item = Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop
                if ($item.pv -and $item.pv -ne '0.0.0.0') {
                    return "Installed | version: $($item.pv) | key: $regPath"
                }
            } catch {}
        }
    }
    return 'Not installed'
}

function Get-DefaultBrowserStatus {
    $regPath = 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice'
    try {
        if (Test-Path -LiteralPath $regPath) {
            $progId = (Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop).ProgId
            if ($progId) { return [string]$progId }
        }
    } catch {}
    return 'Not set / unknown'
}

function Get-DefaultTerminalStatus {
    $regPath = 'HKCU:\Console\%%Startup'
    $known = @{
        '{00000000-0000-0000-0000-000000000000}' = 'Let Windows decide'
        '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}' = 'Windows Console Host (conhost.exe)'
        '{2EACA947-7F5F-4CFA-BA87-8F7FBEEFBE69}' = 'Windows Terminal'
        '{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}' = 'Windows Terminal (DelegationTerminal)'
    }
    try {
        if (Test-Path -LiteralPath $regPath) {
            $props = Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop
            $consoleId = [string]$props.DelegationConsole
            $termId = [string]$props.DelegationTerminal
            $consoleName = if ($known.ContainsKey($consoleId)) { $known[$consoleId] } elseif ($consoleId) { $consoleId } else { 'unset' }
            $termName = if ($known.ContainsKey($termId)) { $known[$termId] } elseif ($termId) { $termId } else { 'unset' }
            return "DelegationConsole=$consoleName; DelegationTerminal=$termName"
        }
    } catch {}
    return 'Let Windows decide (HKCU:\Console\%%Startup not set)'
}

function Get-DiskSpaceSummary {
    try {
        $drive = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction Stop
        $freeGB = [Math]::Round($drive.FreeSpace / 1GB, 2)
        $totalGB = [Math]::Round($drive.Size / 1GB, 2)
        return "C: $freeGB GB free of $totalGB GB total"
    } catch {
        return 'Unable to query C: disk space'
    }
}

$zipFile = $null
$extractStatus = 'Skipped (no release ZIP found)'
try {
    if (Test-Path -LiteralPath $downloadsDir) {
        $zipFile = Get-ChildItem -LiteralPath $downloadsDir -Filter 'jackalope-*.zip' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTimeUtc -Descending |
            Select-Object -First 1
    }
    if ($zipFile) {
        if (Test-Path -LiteralPath $extractDir) {
            Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
        Expand-Archive -LiteralPath $zipFile.FullName -DestinationPath $extractDir -Force
        $extractStatus = "Extracted $($zipFile.Name) to $extractDir"
    } else {
        New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
        $extractStatus = "No jackalope-*.zip found in $downloadsDir"
    }
} catch {
    $extractStatus = "Extraction failed: $($_.Exception.Message)"
}

$lines = New-Object System.Collections.Generic.List[string]
$lines.Add('J.A.C.K.A.L.O.P.E. Clean-Machine Sandbox Environment')
$lines.Add('=====================================================')
$lines.Add("Generated (UTC): $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))")
$lines.Add("Release ZIP: $(if ($zipFile) { $zipFile.Name } else { 'NOT FOUND' })")
$lines.Add("Extract Result: $extractStatus")
$lines.Add('')
$lines.Add("Windows Version: $(Get-WindowsVersionSummary)")
$lines.Add("WebView2 Runtime: $(Get-WebView2Status)")
$lines.Add("Default Browser: $(Get-DefaultBrowserStatus)")
$lines.Add("Default Terminal: $(Get-DefaultTerminalStatus)")
$lines.Add("Free Disk Space: $(Get-DiskSpaceSummary)")
$lines.Add('')
$lines.Add('CLI Tools on PATH:')
foreach ($tool in @('node', 'git', 'npm', 'claude', 'codex', 'agy', 'gh')) {
    $lines.Add("  - $(Get-ToolStatus -Name $tool)")
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($envReportPath, $lines, $utf8NoBom)

if (Test-Path -LiteralPath $extractDir) {
    Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$extractDir`""
}
