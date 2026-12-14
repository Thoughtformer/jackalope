$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$sdkVersion = '1.0.4370.26'
$sdk = Join-Path $env:TEMP "jackalope-webview2-$sdkVersion"
$managed = Join-Path $sdk 'lib/net462'
$desktop = Join-Path $project 'output/desktop'
$current = Join-Path $desktop 'current.txt'
$existing = if (Test-Path -LiteralPath $current) { Get-Content -Raw -LiteralPath $current }
$previous = if ($existing -match '^\d{17}$') { Join-Path $desktop $existing }
$loader = Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll'
if (-not (Test-Path -LiteralPath (Join-Path $managed 'Microsoft.Web.WebView2.WinForms.dll')) -and
    $previous -and (Test-Path -LiteralPath (Join-Path $previous 'Microsoft.Web.WebView2.WinForms.dll')) -and
    (Test-Path -LiteralPath (Join-Path $previous 'Microsoft.Web.WebView2.Core.dll')) -and
    (Test-Path -LiteralPath (Join-Path $previous 'WebView2Loader.dll'))) {
    $managed = $previous
    $loader = Join-Path $previous 'WebView2Loader.dll'
} elseif (-not (Test-Path -LiteralPath (Join-Path $managed 'Microsoft.Web.WebView2.WinForms.dll'))) {
    New-Item -ItemType Directory -Path $sdk -Force | Out-Null
    $archive = Join-Path $sdk 'webview2.zip'
    $package = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg"
    Invoke-WebRequest -Uri $package -OutFile $archive -TimeoutSec 30
    Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
}

$release = Get-Date -Format 'yyyyMMddHHmmssfff'
$output = Join-Path $desktop $release
New-Item -ItemType Directory -Path $output -Force | Out-Null
$core = Join-Path $output 'Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $output 'Microsoft.Web.WebView2.WinForms.dll'
Copy-Item -LiteralPath (Join-Path $managed 'Microsoft.Web.WebView2.Core.dll'), (Join-Path $managed 'Microsoft.Web.WebView2.WinForms.dll'), $loader -Destination $output
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$program = Join-Path $output 'Jackalope.Desktop.exe'
$source = Join-Path $PSScriptRoot 'WorkbenchHost.cs'
$hitTestSource = Join-Path $PSScriptRoot 'WindowChromeHitTest.cs'
$icon = Join-Path $PSScriptRoot 'jackalope.ico'
$iconArg = if (Test-Path -LiteralPath $icon) { "/win32icon:$icon" } else { $null }
$cscArgs = @('/nologo', '/target:winexe', '/platform:x64', "/out:$program", "/reference:$core", "/reference:$forms", '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Management.dll', '/reference:System.Web.Extensions.dll', '/reference:Microsoft.CSharp.dll')
if ($iconArg) { $cscArgs += $iconArg }
$cscArgs += $source
$cscArgs += $hitTestSource
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the JACKALOPE desktop host.' }
Set-Content -LiteralPath (Join-Path $desktop 'current.txt') -Value $release -NoNewline
try {
    $shell = New-Object -ComObject WScript.Shell
    $themeIco = Join-Path $project '.jackalope\app-theme.ico'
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
        if (Test-Path -LiteralPath $themeIco) { $shortcut.IconLocation = "$themeIco,0" }
        elseif (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = "$icon,0" }
        $shortcut.Description = 'Launch J.A.C.K.A.L.O.P.E. Desktop (no console flash)'
        $shortcut.Save()
    }
} catch {}
Get-ChildItem -LiteralPath $desktop -Directory |
    Where-Object { $_.Name -match '^\d{17}$' } |
    Sort-Object Name -Descending |
    Select-Object -Skip 3 |
    ForEach-Object { try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop } catch {} }
Write-Output $program
