param(
    [string]$OutExe = ''
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$appUserModelId = 'Thoughtformer.Jackalope.Desktop'
$sdkVersion = '1.0.4370.26'
$sdk = Join-Path $env:TEMP "jackalope-webview2-$sdkVersion"
$managed = Join-Path $sdk 'lib/net462'
$desktop = Join-Path $project 'output/desktop'
New-Item -ItemType Directory -Path $desktop -Force | Out-Null
$program = Join-Path $desktop 'Jackalope.Desktop.exe'
$isCustomOut = -not [string]::IsNullOrWhiteSpace($OutExe)
if ($isCustomOut) {
    $outParent = Split-Path -Parent $OutExe
    if ($outParent) { New-Item -ItemType Directory -Path $outParent -Force | Out-Null }
    $program = $OutExe
}
$loader = Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll'

if (-not (Test-Path -LiteralPath (Join-Path $managed 'Microsoft.Web.WebView2.WinForms.dll'))) {
    if ((Test-Path -LiteralPath (Join-Path $desktop 'Microsoft.Web.WebView2.WinForms.dll')) -and
        (Test-Path -LiteralPath (Join-Path $desktop 'Microsoft.Web.WebView2.Core.dll')) -and
        (Test-Path -LiteralPath (Join-Path $desktop 'WebView2Loader.dll'))) {
        $managed = $desktop
        $loader = Join-Path $desktop 'WebView2Loader.dll'
    } else {
        $datedFallback = Get-ChildItem -LiteralPath $desktop -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d{17}$' } |
            Sort-Object Name -Descending |
            Where-Object {
                (Test-Path -LiteralPath (Join-Path $_.FullName 'Microsoft.Web.WebView2.WinForms.dll')) -and
                (Test-Path -LiteralPath (Join-Path $_.FullName 'Microsoft.Web.WebView2.Core.dll')) -and
                (Test-Path -LiteralPath (Join-Path $_.FullName 'WebView2Loader.dll'))
            } |
            Select-Object -First 1
        if ($datedFallback) {
            $managed = $datedFallback.FullName
            $loader = Join-Path $datedFallback.FullName 'WebView2Loader.dll'
        } else {
            New-Item -ItemType Directory -Path $sdk -Force | Out-Null
            $archive = Join-Path $sdk 'webview2.zip'
            $package = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg"
            Invoke-WebRequest -Uri $package -OutFile $archive -TimeoutSec 30
            # Pinned to the package hash NuGet publishes for this version (SHA-512 matches).
            $expectedHash = '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'
            $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -ne $expectedHash) {
                Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
                throw "WebView2 SDK package hash mismatch (expected $expectedHash, got $actualHash)."
            }
            Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
        }
    }
}

if (Test-Path -LiteralPath $program) {
    try {
        $lockCheck = [System.IO.File]::Open($program, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $lockCheck.Close()
    } catch {
        Write-Error "Cannot update $program because Jackalope is currently running. Close Jackalope and re-run desktop\build.ps1."
        exit 1
    }
}

$binDest = if ($isCustomOut -and $outParent) { $outParent } else { $desktop }
$core = Join-Path $binDest 'Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $binDest 'Microsoft.Web.WebView2.WinForms.dll'
$loaderDest = Join-Path $binDest 'WebView2Loader.dll'
foreach ($pair in @(
    @((Join-Path $managed 'Microsoft.Web.WebView2.Core.dll'), $core),
    @((Join-Path $managed 'Microsoft.Web.WebView2.WinForms.dll'), $forms),
    @($loader, $loaderDest)
)) {
    $srcFull = [System.IO.Path]::GetFullPath($pair[0])
    $dstFull = [System.IO.Path]::GetFullPath($pair[1])
    if (-not [string]::Equals($srcFull, $dstFull, [StringComparison]::OrdinalIgnoreCase)) {
        Copy-Item -LiteralPath $srcFull -Destination $dstFull -Force
    }
}

$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$source = Join-Path $PSScriptRoot 'WorkbenchHost.cs'
$hitTestSource = Join-Path $PSScriptRoot 'WindowChromeHitTest.cs'
$themedIconSource = Join-Path $PSScriptRoot 'ThemedIcon.cs'
$nodeRuntimeSource = Join-Path $PSScriptRoot 'NodeRuntime.cs'
$icon = Join-Path $PSScriptRoot 'jackalope.ico'
$iconArg = if (Test-Path -LiteralPath $icon) { "/win32icon:$icon" } else { $null }
$cscArgs = @('/nologo', '/target:winexe', '/platform:x64', '/main:DesktopEntry', "/out:$program", "/reference:$core", "/reference:$forms", '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Management.dll', '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll', '/reference:Microsoft.CSharp.dll')
if ($iconArg) { $cscArgs += $iconArg }
$cscArgs += $source
$cscArgs += $hitTestSource
$cscArgs += $themedIconSource
$cscArgs += $nodeRuntimeSource
$cscArgs += (Join-Path $PSScriptRoot 'UpdateApply.cs')
$cscArgs += (Join-Path $PSScriptRoot 'ChatProcess.cs')
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the JACKALOPE desktop host.' }

if ($isCustomOut) {
    Write-Output $program
    exit 0
}

. (Join-Path $PSScriptRoot 'repair-taskbar-pin.ps1')

$iconLocation = Resolve-ThemedIconLocation -ProjectRoot $project -FallbackIcon $icon

try {
    $shell = New-Object -ComObject WScript.Shell
    $shortcutPaths = [System.Collections.Generic.List[string]]::new()
    $shortcutPaths.Add((Join-Path $project 'Open JACKALOPE Desktop.lnk'))
    foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
        if ($dir) {
            $candidate = Join-Path $dir 'Open JACKALOPE Desktop.lnk'
            if (Test-Path -LiteralPath $candidate) { $shortcutPaths.Add($candidate) }
        }
    }
    foreach ($lnkPath in ($shortcutPaths | Select-Object -Unique)) {
        $shortcut = $shell.CreateShortcut($lnkPath)
        $shortcut.TargetPath = $program
        $shortcut.Arguments = ''
        $shortcut.WorkingDirectory = $project
        $shortcut.WindowStyle = 1
        if ($iconLocation) { $shortcut.IconLocation = $iconLocation }
        $shortcut.Description = 'Launch J.A.C.K.A.L.O.P.E. Desktop (no console flash)'
        $shortcut.Save()
        Set-ShortcutAppUserModelId -LnkPath $lnkPath -AppUserModelId $appUserModelId
        [ShortcutAppIdHelper]::NotifyIconUpdated($lnkPath)
    }
} catch {}

try {
    [void](Repair-JackalopeTaskbarPins -ProjectRoot $project -StableExe $program -IconLocation $iconLocation -AppUserModelId $appUserModelId)
} catch {}

Write-Output $program
