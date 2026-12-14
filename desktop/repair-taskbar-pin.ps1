$shortcutPropHelper = @'
using System;
using System.Runtime.InteropServices;

public static class ShortcutAppIdHelper
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PROPVARIANT
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
    interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    interface IPropertyStore
    {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PROPERTYKEY pkey);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        void Commit();
    }

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pvar);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern void SHChangeNotify(int eventId, uint flags, string item1, string item2);

    public static void NotifyIconUpdated(string filePath)
    {
        try {
            if (!String.IsNullOrEmpty(filePath)) {
                SHChangeNotify(0x00002000, 0x0005, filePath, null);
            }
            SHChangeNotify(0x08000000, 0x0000, null, null);
        } catch {}
    }

    static readonly PROPERTYKEY PKEY_AppUserModel_ID = new PROPERTYKEY {
        fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
        pid = 5,
    };

    public static void SetAppUserModelId(string lnkPath, string appId)
    {
        object link = new ShellLink();
        try {
            var file = (IPersistFile)link;
            file.Load(lnkPath, 2); // STGM_READWRITE
            var store = (IPropertyStore)link;
            var key = PKEY_AppUserModel_ID;
            var pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(appId) }; // VT_LPWSTR
            try {
                store.SetValue(ref key, ref pv);
                store.Commit();
            } finally {
                PropVariantClear(ref pv);
            }
            file.Save(lnkPath, true);
        } finally {
            Marshal.ReleaseComObject(link);
        }
    }

    public static string GetAppUserModelId(string lnkPath)
    {
        object link = new ShellLink();
        try {
            var file = (IPersistFile)link;
            file.Load(lnkPath, 0); // STGM_READ
            var store = (IPropertyStore)link;
            var key = PKEY_AppUserModel_ID;
            PROPVARIANT pv;
            store.GetValue(ref key, out pv);
            try {
                if (pv.vt == 31 && pv.pwszVal != IntPtr.Zero) {
                    return Marshal.PtrToStringUni(pv.pwszVal);
                }
                return "";
            } finally {
                PropVariantClear(ref pv);
            }
        } finally {
            Marshal.ReleaseComObject(link);
        }
    }
}
'@

if (-not ('ShortcutAppIdHelper' -as [type])) {
    Add-Type -TypeDefinition $shortcutPropHelper -Language CSharp
}

function Resolve-ThemedIconLocation {
    param(
        [string]$ProjectRoot = '',
        [string]$UserDataDir = '',
        [string]$FallbackIcon = ''
    )
    $dataDir = if ($UserDataDir) {
        $UserDataDir
    } elseif ($env:JACKALOPE_USER_DATA_DIR) {
        $env:JACKALOPE_USER_DATA_DIR.Trim()
    } else {
        Join-Path $env:LOCALAPPDATA 'Jackalope'
    }
    $settingsFile = Join-Path $dataDir 'icon-settings.json'
    if (Test-Path -LiteralPath $settingsFile) {
        try {
            $parsed = Get-Content -Raw -LiteralPath $settingsFile | ConvertFrom-Json
            if ($parsed.iconPath -and (Test-Path -LiteralPath $parsed.iconPath)) {
                return ($parsed.iconPath + ',0')
            }
        } catch {}
    }
    if ($ProjectRoot) {
        $legacy = Join-Path $ProjectRoot '.jackalope\app-theme.ico'
        if (Test-Path -LiteralPath $legacy) { return ($legacy + ',0') }
    }
    if ($FallbackIcon -and (Test-Path -LiteralPath $FallbackIcon)) {
        return ($FallbackIcon + ',0')
    }
    return ''
}

function Set-ShortcutAppUserModelId {
    param(
        [Parameter(Mandatory)][string]$LnkPath,
        [Parameter(Mandatory)][string]$AppUserModelId
    )
    if (Test-Path -LiteralPath $LnkPath) {
        [ShortcutAppIdHelper]::SetAppUserModelId($LnkPath, $AppUserModelId)
    }
}

function Test-IsJackalopeShortcut {
    param(
        [string]$TargetPath,
        [string]$Arguments,
        [string]$ProjectRoot
    )
    $desktopDir = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'output\desktop')).TrimEnd('\') + '\'
    if ($TargetPath) {
        try {
            $fullTarget = [System.IO.Path]::GetFullPath($TargetPath)
            if ($fullTarget.StartsWith($desktopDir, [StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }
        } catch {}
        $leaf = [System.IO.Path]::GetFileName($TargetPath)
        if ($leaf -in @('powershell.exe', 'pwsh.exe', 'cmd.exe')) {
            if ($Arguments -and $Arguments -match 'Open JACKALOPE\.ps1') {
                return $true
            }
        }
    }
    return $false
}

function Repair-JackalopeTaskbarPins {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$StableExe,
        [string]$IconLocation = '',
        [string]$AppUserModelId = 'Thoughtformer.Jackalope.Desktop',
        [string]$PinDirectory = (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'),
        [string]$BackupDirectory = (Join-Path $env:LOCALAPPDATA 'Jackalope\lnk-backups')
    )
    if (-not $PinDirectory -or -not (Test-Path -LiteralPath $PinDirectory)) { return @() }
    $repaired = @()
    $shell = New-Object -ComObject WScript.Shell
    $fullStable = [System.IO.Path]::GetFullPath($StableExe)

    foreach ($lnk in Get-ChildItem -LiteralPath $PinDirectory -Filter '*.lnk' -File -ErrorAction SilentlyContinue) {
        try {
            $sc = $shell.CreateShortcut($lnk.FullName)
            $oldTarget = [string]$sc.TargetPath
            $oldArgs = [string]$sc.Arguments
            if (-not (Test-IsJackalopeShortcut -TargetPath $oldTarget -Arguments $oldArgs -ProjectRoot $ProjectRoot)) {
                continue
            }
            $currentAppId = ''
            try { $currentAppId = [ShortcutAppIdHelper]::GetAppUserModelId($lnk.FullName) } catch {}
            $targetMatches = $false
            try { $targetMatches = [string]::Equals([System.IO.Path]::GetFullPath($oldTarget), $fullStable, [StringComparison]::OrdinalIgnoreCase) } catch {}
            $argsEmpty = [string]::IsNullOrWhiteSpace($oldArgs)
            $appIdMatches = [string]::Equals($currentAppId, $AppUserModelId, [StringComparison]::Ordinal)
            $oldIcon = [string]$sc.IconLocation
            $iconMatches = (-not $IconLocation) -or [string]::Equals($oldIcon, $IconLocation, [StringComparison]::OrdinalIgnoreCase)
            if ($targetMatches -and $argsEmpty -and $appIdMatches -and $iconMatches) { continue }

            New-Item -ItemType Directory -Path $BackupDirectory -Force | Out-Null
            $stamp = Get-Date -Format 'yyyyMMddHHmmss'
            $backupPath = Join-Path $BackupDirectory ("$stamp-" + $lnk.Name)
            Copy-Item -LiteralPath $lnk.FullName -Destination $backupPath -Force

            $sc.TargetPath = $fullStable
            $sc.Arguments = ''
            $sc.WorkingDirectory = $ProjectRoot
            $sc.WindowStyle = 1
            if ($IconLocation) { $sc.IconLocation = $IconLocation }
            $sc.Description = 'Launch J.A.C.K.A.L.O.P.E. Desktop (no console flash)'
            $sc.Save()
            Set-ShortcutAppUserModelId -LnkPath $lnk.FullName -AppUserModelId $AppUserModelId
            [ShortcutAppIdHelper]::NotifyIconUpdated($lnk.FullName)

            Write-Host "Repaired pinned taskbar shortcut: $($lnk.FullName)"
            Write-Host "  Backup: $backupPath"
            Write-Host "  Old target: $oldTarget $oldArgs"
            Write-Host "  New target: $fullStable (AppUserModelID=$AppUserModelId)"
            $repaired += [pscustomobject]@{
                Shortcut   = $lnk.FullName
                Backup     = $backupPath
                OldTarget  = $oldTarget
                NewTarget  = $fullStable
            }
        } catch {}
    }
    return $repaired
}
