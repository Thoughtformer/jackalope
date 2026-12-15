using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class ThemedIcon
{
    public const string DefaultTheme = "default-dark";
    public const string DefaultChroma = "#68b8ff";
    public const string DefaultWell = "#0c0e12";

    public static string GetUserDataDir(string envOverride, string localAppData)
    {
        if (!String.IsNullOrWhiteSpace(envOverride)) return envOverride.Trim();
        var baseDir = !String.IsNullOrWhiteSpace(localAppData)
            ? localAppData
            : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(baseDir, "Jackalope");
    }

    public static string SanitizeTheme(string theme)
    {
        var raw = (theme ?? "").Trim().ToLowerInvariant();
        var clean = Regex.Replace(raw, @"[^a-z0-9_-]+", "-").Trim('-');
        if (clean.Length > 48) clean = clean.Substring(0, 48);
        return String.IsNullOrEmpty(clean) ? DefaultTheme : clean;
    }

    public static string NormalizeHex(string color, string fallback)
    {
        var raw = (color ?? "").Trim();
        if (Regex.IsMatch(raw, @"^#[0-9a-fA-F]{6}$")) return raw.ToLowerInvariant();
        if (Regex.IsMatch(raw, @"^#[0-9a-fA-F]{3}$")) {
            return ("#" + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3]).ToLowerInvariant();
        }
        return fallback;
    }

    public static string GetThemedIconPath(string userDataDir, string theme, string chroma)
    {
        var safeTheme = SanitizeTheme(theme);
        var hex = NormalizeHex(chroma, DefaultChroma).Substring(1);
        return Path.Combine(userDataDir, "icons", safeTheme + "-" + hex + ".ico");
    }

    public static string ReadSavedIconPath(string userDataDir)
    {
        try {
            var settingsPath = Path.Combine(userDataDir, "icon-settings.json");
            if (!File.Exists(settingsPath)) return null;
            var json = new JavaScriptSerializer();
            var parsed = json.DeserializeObject(File.ReadAllText(settingsPath, Encoding.UTF8)) as Dictionary<string, object>;
            if (parsed == null) return null;
            object rawIcon;
            if (parsed.TryGetValue("iconPath", out rawIcon) && rawIcon is string) {
                var candidate = ((string)rawIcon).Trim();
                if (!String.IsNullOrEmpty(candidate) && File.Exists(candidate)) return candidate;
            }
            object rawTheme, rawChroma;
            parsed.TryGetValue("theme", out rawTheme);
            parsed.TryGetValue("chroma", out rawChroma);
            var derived = GetThemedIconPath(userDataDir, rawTheme as string, rawChroma as string);
            return File.Exists(derived) ? derived : null;
        } catch {
            return null;
        }
    }

    public static void WriteIconSettings(string userDataDir, string theme, string chroma, string well, string icoPath)
    {
        Directory.CreateDirectory(userDataDir);
        var settingsPath = Path.Combine(userDataDir, "icon-settings.json");
        var json = new JavaScriptSerializer();
        var payload = json.Serialize(new {
            theme = SanitizeTheme(theme),
            chroma = NormalizeHex(chroma, DefaultChroma),
            well = NormalizeHex(well, DefaultWell),
            iconPath = icoPath,
        });
        var tmp = settingsPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(tmp, payload + Environment.NewLine, new UTF8Encoding(false));
        if (File.Exists(settingsPath)) File.Delete(settingsPath);
        File.Move(tmp, settingsPath);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PROPVARIANT
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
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

    static readonly Guid AppUserModelFmtId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    static readonly Guid IID_IPropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");

    [DllImport("shell32.dll")]
    static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PROPVARIANT pvar);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern void SHChangeNotify(int eventId, uint flags, string item1, string item2);

    static void SetStringProp(IPropertyStore store, uint pid, string value)
    {
        if (String.IsNullOrEmpty(value)) return;
        var key = new PROPERTYKEY { fmtid = AppUserModelFmtId, pid = pid };
        var pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(value) };
        try {
            store.SetValue(ref key, ref pv);
        } finally {
            PropVariantClear(ref pv);
        }
    }

    public static void ApplyWindowRelaunchProperties(IntPtr hwnd, string appUserModelId, string relaunchCommand, string displayName, string iconResource)
    {
        if (hwnd == IntPtr.Zero) return;
        IPropertyStore store = null;
        try {
            var iid = IID_IPropertyStore;
            if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) != 0 || store == null) return;
            SetStringProp(store, 5, appUserModelId);     // System.AppUserModel.ID
            SetStringProp(store, 2, relaunchCommand);    // System.AppUserModel.RelaunchCommand
            SetStringProp(store, 4, displayName);        // System.AppUserModel.RelaunchDisplayNameResource
            SetStringProp(store, 3, iconResource);       // System.AppUserModel.RelaunchIconResource
            store.Commit();
        } catch {
        } finally {
            if (store != null) Marshal.ReleaseComObject(store);
        }
    }

    public static void NotifyIconUpdated(string filePath)
    {
        try {
            if (!String.IsNullOrEmpty(filePath)) {
                SHChangeNotify(0x00002000, 0x0005, filePath, null); // SHCNE_UPDATEITEM | SHCNF_PATHW
            }
            SHChangeNotify(0x08000000, 0x0000, null, null); // SHCNE_ASSOCCHANGED | SHCNF_IDLIST
        } catch {}
    }
}
