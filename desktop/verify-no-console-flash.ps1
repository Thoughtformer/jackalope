param(
    [int]$DurationSeconds = 20,
    [int]$PollMs = 15,
    [ValidateSet('both', 'shortcut', 'exe')]
    [string]$PathMode = 'both',
    [string]$JsonOut = ''
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot

$helperCode = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public sealed class WinEnumHelper
{
    public sealed class WinInfo
    {
        public long Handle;
        public uint Pid;
        public string ClassName;
        public string Title;
    }

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    public static List<WinInfo> SnapshotVisible()
    {
        var list = new List<WinInfo>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            var cls = new StringBuilder(128);
            GetClassName(hWnd, cls, cls.Capacity);
            var title = new StringBuilder(256);
            GetWindowText(hWnd, title, title.Capacity);
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            list.Add(new WinInfo {
                Handle = hWnd.ToInt64(),
                Pid = pid,
                ClassName = cls.ToString(),
                Title = title.ToString(),
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
'@

if (-not ('WinEnumHelper' -as [type])) {
    Add-Type -TypeDefinition $helperCode -Language CSharp
}

$suspectClasses = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($c in @('ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS')) { [void]$suspectClasses.Add($c) }

$suspectProcs = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($p in @(
    'cmd.exe', 'conhost.exe', 'powershell.exe', 'pwsh.exe', 'node.exe',
    'git.exe', 'hc.exe', 'where.exe', 'tasklist.exe', 'wscript.exe', 'OpenConsole.exe'
)) { [void]$suspectProcs.Add($p) }

function Get-ProcessSnapshot {
    $map = @{}
    try {
        foreach ($p in Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue) {
            $map[[int]$p.ProcessId] = [pscustomobject]@{
                Pid         = [int]$p.ProcessId
                ParentPid   = [int]$p.ParentProcessId
                Name        = [string]$p.Name
                CommandLine = [string]$p.CommandLine
            }
        }
    } catch {}
    return $map
}

function Resolve-ShortcutTarget {
    param([string]$LnkPath)
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($LnkPath)
    return [pscustomobject]@{
        TargetPath       = [string]$sc.TargetPath
        Arguments        = [string]$sc.Arguments
        WorkingDirectory = [string]$sc.WorkingDirectory
        WindowStyle      = [int]$sc.WindowStyle
    }
}

function Stop-LaunchedTree {
    param([int]$RootPid)
    if ($RootPid -le 0) { return }
    try {
        $snap = Get-ProcessSnapshot
        $toKill = [System.Collections.Generic.List[int]]::new()
        $queue = [System.Collections.Generic.Queue[int]]::new()
        $queue.Enqueue($RootPid)
        $seen = [System.Collections.Generic.HashSet[int]]::new()
        while ($queue.Count -gt 0) {
            $cur = $queue.Dequeue()
            if (-not $seen.Add($cur)) { continue }
            $toKill.Add($cur)
            foreach ($entry in $snap.Values) {
                if ($entry.ParentPid -eq $cur -and -not $seen.Contains($entry.Pid)) {
                    $queue.Enqueue($entry.Pid)
                }
            }
        }
        $toKill.Reverse()
        foreach ($id in $toKill) {
            try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } catch {}
        }
    } catch {}
}

function Invoke-LaunchMeasurement {
    param(
        [string]$Label,
        [string]$FilePath,
        [string]$Arguments,
        [string]$WorkingDirectory
    )

    Write-Host "`n=== Measuring path: $Label ==="
    Write-Host "Target: $FilePath"
    if ($Arguments) { Write-Host "Args:   $Arguments" }

    if (-not $FilePath -or -not (Test-Path -LiteralPath $FilePath)) {
        Write-Host "SKIP: target does not exist ($FilePath)"
        return [pscustomobject]@{
            Label          = $Label
            Target         = $FilePath
            Skipped        = $true
            Flashes        = @()
            SpawnedProcs   = @()
        }
    }

    $baselineWins = [System.Collections.Generic.HashSet[long]]::new()
    foreach ($w in [WinEnumHelper]::SnapshotVisible()) { [void]$baselineWins.Add($w.Handle) }
    $baselineProcs = Get-ProcessSnapshot
    $baselinePids = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($k in $baselineProcs.Keys) { [void]$baselinePids.Add($k) }

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FilePath
    if ($Arguments) { $psi.Arguments = $Arguments }
    $psi.WorkingDirectory = if ($WorkingDirectory -and (Test-Path -LiteralPath $WorkingDirectory)) { $WorkingDirectory } else { $project }
    $psi.UseShellExecute = $true

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $proc = [System.Diagnostics.Process]::Start($psi)
    $rootPid = if ($proc) { $proc.Id } else { 0 }

    $flashes = @{}
    $spawned = @{}
    $procCache = @{}
    foreach ($k in $baselineProcs.Keys) { $procCache[$k] = $baselineProcs[$k] }

    $lastCimMs = -1000
    $durationMs = $DurationSeconds * 1000

    while ($sw.ElapsedMilliseconds -lt $durationMs) {
        $nowMs = $sw.ElapsedMilliseconds
        $visible = [WinEnumHelper]::SnapshotVisible()

        if (($nowMs - $lastCimMs) -ge 150) {
            $lastCimMs = $nowMs
            $snap = Get-ProcessSnapshot
            foreach ($kv in $snap.GetEnumerator()) {
                $procCache[$kv.Key] = $kv.Value
                if (-not $baselinePids.Contains($kv.Key) -and -not $spawned.ContainsKey($kv.Key)) {
                    $spawned[$kv.Key] = [pscustomobject]@{
                        Pid         = $kv.Value.Pid
                        ParentPid   = $kv.Value.ParentPid
                        Name        = $kv.Value.Name
                        CommandLine = $kv.Value.CommandLine
                        FirstSeenMs = $nowMs
                    }
                }
            }
        }

        foreach ($w in $visible) {
            if ($baselineWins.Contains($w.Handle)) { continue }
            $pidInt = [int]$w.Pid
            $procName = ''
            if ($procCache.ContainsKey($pidInt)) {
                $procName = $procCache[$pidInt].Name
            } else {
                try {
                    $pObj = Get-Process -Id $pidInt -ErrorAction SilentlyContinue
                    if ($pObj) { $procName = $pObj.ProcessName + '.exe' }
                } catch {}
            }
            $isSuspect = $suspectClasses.Contains($w.ClassName) -or ($procName -and $suspectProcs.Contains($procName))
            if (-not $isSuspect) { continue }

            $key = "$($w.Handle):$pidInt"
            if (-not $flashes.ContainsKey($key)) {
                $flashes[$key] = [pscustomobject]@{
                    Handle      = $w.Handle
                    ClassName   = $w.ClassName
                    Title       = $w.Title
                    Pid         = $pidInt
                    ProcessName = $procName
                    FirstSeenMs = $nowMs
                    LastSeenMs  = $nowMs
                    Samples     = 1
                }
            } else {
                $flashes[$key].LastSeenMs = $nowMs
                $flashes[$key].Samples++
                if (-not $flashes[$key].Title -and $w.Title) { $flashes[$key].Title = $w.Title }
            }
        }

        Start-Sleep -Milliseconds $PollMs
    }

    # Final CIM refresh for metadata enrichment before cleanup
    $finalSnap = Get-ProcessSnapshot
    foreach ($kv in $finalSnap.GetEnumerator()) { $procCache[$kv.Key] = $kv.Value }

    $flashList = @()
    foreach ($f in ($flashes.Values | Sort-Object FirstSeenMs)) {
        $meta = if ($procCache.ContainsKey($f.Pid)) { $procCache[$f.Pid] } else { $null }
        $ppid = if ($meta) { $meta.ParentPid } else { 0 }
        $parentMeta = if ($ppid -and $procCache.ContainsKey($ppid)) { $procCache[$ppid] } else { $null }
        $visibleMs = [Math]::Max($PollMs, [int]($f.LastSeenMs - $f.FirstSeenMs + $PollMs))
        $flashList += [pscustomobject]@{
            Handle        = $f.Handle
            ClassName     = $f.ClassName
            Title         = $f.Title
            Pid           = $f.Pid
            ProcessName   = if ($meta -and $meta.Name) { $meta.Name } else { $f.ProcessName }
            CommandLine   = if ($meta) { $meta.CommandLine } else { '' }
            ParentPid     = $ppid
            ParentName    = if ($parentMeta) { $parentMeta.Name } else { '' }
            ParentCmdLine = if ($parentMeta) { $parentMeta.CommandLine } else { '' }
            FirstSeenMs   = $f.FirstSeenMs
            VisibleMs     = $visibleMs
            Samples       = $f.Samples
        }
    }

    $spawnList = @()
    foreach ($s in ($spawned.Values | Sort-Object FirstSeenMs)) {
        $parentMeta = if ($s.ParentPid -and $procCache.ContainsKey($s.ParentPid)) { $procCache[$s.ParentPid] } else { $null }
        $spawnList += [pscustomobject]@{
            Pid         = $s.Pid
            Name        = $s.Name
            ParentPid   = $s.ParentPid
            ParentName  = if ($parentMeta) { $parentMeta.Name } else { '' }
            CommandLine = $s.CommandLine
            FirstSeenMs = $s.FirstSeenMs
        }
    }

    Stop-LaunchedTree -RootPid $rootPid
    Start-Sleep -Milliseconds 500

    Write-Host "Visible console/suspect windows: $($flashList.Count)"
    foreach ($fl in $flashList) {
        Write-Host ("  [FLASH] class={0} proc={1} (pid={2}) parent={3} (ppid={4}) first={5}ms visible~={6}ms cmd={7}" -f `
            $fl.ClassName, $fl.ProcessName, $fl.Pid, $fl.ParentName, $fl.ParentPid, $fl.FirstSeenMs, $fl.VisibleMs, $fl.CommandLine)
    }
    Write-Host "Spawned processes captured: $($spawnList.Count)"
    foreach ($sp in $spawnList) {
        Write-Host ("  [PROC +{0}ms] {1} (pid={2}) <- {3} (ppid={4}) cmd={5}" -f `
            $sp.FirstSeenMs, $sp.Name, $sp.Pid, $sp.ParentName, $sp.ParentPid, $sp.CommandLine)
    }

    return [pscustomobject]@{
        Label        = $Label
        Target       = $FilePath
        Skipped      = $false
        Flashes      = $flashList
        SpawnedProcs = $spawnList
    }
}

$results = @()

if ($PathMode -in @('both', 'shortcut')) {
    $lnkPath = Join-Path $project 'Open JACKALOPE Desktop.lnk'
    if (Test-Path -LiteralPath $lnkPath) {
        $sc = Resolve-ShortcutTarget -LnkPath $lnkPath
        $results += Invoke-LaunchMeasurement -Label 'shortcut' -FilePath $sc.TargetPath -Arguments $sc.Arguments -WorkingDirectory $sc.WorkingDirectory
    } else {
        Write-Host "SKIP: repo-root shortcut not found at $lnkPath"
    }
}

if ($PathMode -in @('both', 'exe')) {
    $stableExe = Join-Path $project 'output\desktop\Jackalope.Desktop.exe'
    $exeTarget = $stableExe
    if (-not (Test-Path -LiteralPath $exeTarget)) {
        $currentFile = Join-Path $project 'output\desktop\current.txt'
        if (Test-Path -LiteralPath $currentFile) {
            $rel = (Get-Content -Raw -LiteralPath $currentFile).Trim()
            if ($rel -match '^\d{17}$') {
                $candidate = Join-Path $project "output\desktop\$rel\Jackalope.Desktop.exe"
                if (Test-Path -LiteralPath $candidate) { $exeTarget = $candidate }
            }
        }
    }
    $results += Invoke-LaunchMeasurement -Label 'exe' -FilePath $exeTarget -Arguments '' -WorkingDirectory $project
}

if ($JsonOut) {
    $results | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $JsonOut -Encoding UTF8
}

$totalFlashes = 0
foreach ($r in $results) { $totalFlashes += $r.Flashes.Count }
if ($totalFlashes -gt 0) {
    Write-Host "`nRESULT: FAIL ($totalFlashes console/suspect window flash(es) detected)"
    exit 1
}
Write-Host "`nRESULT: PASS (0 console/suspect window flashes detected)"
exit 0
