using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class UpdateProgress : IDisposable
{
    const string Updating = "Updating Jackalope. This takes about a minute; it reopens by itself.";
    const string Restoring = "Restoring the previous version...";
    readonly Thread thread;
    readonly ManualResetEvent ready = new ManualResetEvent(false);
    Form form;
    Label label;
    bool allowClose;
    bool closed;
    volatile bool restoring;

    internal UpdateProgress()
    {
        thread = new Thread(ShowWindow);
        thread.IsBackground = true;
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }
    void ShowWindow()
    {
        try {
            using (form = new Form()) {
                form.Text = "Jackalope update";
                form.ClientSize = new Size(400, 100);
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.ControlBox = false;
                form.StartPosition = FormStartPosition.CenterScreen;
                form.ShowInTaskbar = false;
                form.TopMost = true;
                label = new Label { Text = restoring ? Restoring : Updating, AutoSize = false, Location = new Point(16, 15), Size = new Size(368, 38) };
                var progress = new ProgressBar { Location = new Point(16, 60), Size = new Size(368, 20), Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30 };
                form.Controls.Add(label);
                form.Controls.Add(progress);
                form.FormClosing += (sender, args) => { if (!allowClose) args.Cancel = true; };
                var handle = form.Handle;
                ready.Set();
                if (restoring) label.Text = Restoring;
                Application.Run(form);
            }
        } catch { /* Update and recovery must still run if the window cannot be shown. */ }
        finally { ready.Set(); }
    }
    internal void ShowRestoring()
    {
        restoring = true;
        if (!ready.WaitOne(0)) return;
        try { if (form != null && !form.IsDisposed) form.BeginInvoke((Action)(() => label.Text = Restoring)); }
        catch (InvalidOperationException) { }
    }
    public void Dispose()
    {
        if (closed) return;
        closed = true;
        ready.WaitOne();
        try { if (form != null && !form.IsDisposed) form.BeginInvoke((Action)(() => { allowClose = true; form.Close(); })); }
        catch (InvalidOperationException) { }
        thread.Join();
        ready.Dispose();
    }
}

static class DesktopEntry
{
    [STAThread] static void Main(string[] args)
    {
        if (args.Length == 3 && args[0] == "--apply-update") {
            int pid;
            if (Int32.TryParse(args[2], out pid)) UpdateApply.Run(args[1], pid);
            return;
        }
        bool markerStart = args.Length == 2 && args[0] == "--update-marker";
        if (!markerStart && UpdateApply.HasJournal()) {
            UpdateApply.StartHelper(null, Process.GetCurrentProcess().Id, AppDomain.CurrentDomain.BaseDirectory, true);
            return;
        }
        // Avoid resolving the WebView2-dependent host until helper/recovery modes are ruled out.
        typeof(DesktopEntry).Assembly.GetType("WorkbenchHost").GetMethod("Start", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic).Invoke(null, new object[] { args });
    }
}

// Runs from a copy outside the installation, before the desktop host is initialized.
static class UpdateApply
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    static string Updates { get { return Path.GetFullPath(Path.Combine(ThemedIcon.GetUserDataDir(Environment.GetEnvironmentVariable("JACKALOPE_USER_DATA_DIR"), null), "updates")); } }
    static string Journal { get { return Path.Combine(Updates, "journal.json"); } }
    static string Log { get { return Path.Combine(Updates, "apply.log"); } }

    static void WriteLog(string text) { Directory.CreateDirectory(Updates); File.AppendAllText(Log, DateTime.UtcNow.ToString("o") + " " + text + Environment.NewLine); }
    static Dictionary<string, object> ReadJson(string path) { return Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8)); }
    static string Text(Dictionary<string, object> data, string name) { object value; return data.TryGetValue(name, out value) ? value as string : null; }
    static string[] Files(Dictionary<string, object> manifest)
    {
        object value;
        var items = manifest.TryGetValue("files", out value) ? value as IList : null;
        if (items == null) throw new InvalidDataException("Invalid release manifest files.");
        return items.Cast<object>().Select(x => { var s = x as string; if (s == null) throw new InvalidDataException("Invalid manifest path."); return s; }).ToArray();
    }
    static bool Inside(string root, string path)
    {
        return Path.GetFullPath(path).StartsWith(Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }
    static string SafePath(string root, string relative)
    {
        if (String.IsNullOrEmpty(relative) || relative.IndexOf('\\') >= 0 || relative.IndexOf(':') >= 0 || relative.StartsWith("/", StringComparison.Ordinal)) throw new InvalidDataException("Invalid release path.");
        var parts = relative.Split('/');
        if (parts.Any(p => p.Length == 0 || p == "." || p == ".." || p.Equals(".jackalope", StringComparison.OrdinalIgnoreCase) || p.EndsWith(".") || p.EndsWith(" "))) throw new InvalidDataException("Unsafe release path: " + relative);
        string path = Path.GetFullPath(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
        if (!Inside(root, path)) throw new InvalidDataException("Release path escapes installation.");
        string current = Path.GetFullPath(root);
        foreach (string part in parts) {
            current = Path.Combine(current, part);
            if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException("Release path contains a link: " + relative);
        }
        return path;
    }
    static bool SkipProfile(string name) { return name.Equals("desktop-workbench", StringComparison.OrdinalIgnoreCase) || name.Equals("chat-profiles", StringComparison.OrdinalIgnoreCase); }
    static void CopyTree(string source, string target, bool stateRoot = false)
    {
        if ((File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0) throw new IOException("Cannot back up a linked state directory.");
        Directory.CreateDirectory(target);
        foreach (var file in Directory.GetFiles(source)) {
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) throw new IOException("Cannot back up a linked state file.");
            File.Copy(file, Path.Combine(target, Path.GetFileName(file)), true);
        }
        foreach (var dir in Directory.GetDirectories(source)) if (!stateRoot || !SkipProfile(Path.GetFileName(dir))) CopyTree(dir, Path.Combine(target, Path.GetFileName(dir)));
    }
    static long TreeSize(string source, bool stateRoot = false)
    {
        if ((File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0) throw new IOException("Cannot back up a linked state directory.");
        long total = 0;
        foreach (var file in Directory.GetFiles(source)) {
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) throw new IOException("Cannot back up a linked state file.");
            total = checked(total + new FileInfo(file).Length);
        }
        foreach (var dir in Directory.GetDirectories(source)) if (!stateRoot || !SkipProfile(Path.GetFileName(dir))) total = checked(total + TreeSize(dir));
        return total;
    }
    static string Hash(string path)
    {
        using (var stream = File.OpenRead(path)) using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }
    static void AtomicCopy(string source, string target, string temporary)
    {
        if (File.Exists(temporary)) File.Delete(temporary);
        if (File.Exists(target) && new FileInfo(source).Length == new FileInfo(target).Length && Hash(source) == Hash(target)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        File.Copy(source, temporary);
        using (var file = new FileStream(temporary, FileMode.Open, FileAccess.Write, FileShare.None)) file.Flush(true);
        if (File.Exists(target)) File.Replace(temporary, target, null); else File.Move(temporary, target);
    }
    static void SaveJournal(Dictionary<string, object> value)
    {
        string temp = Journal + ".tmp";
        var data = new UTF8Encoding(false).GetBytes(Json.Serialize(value));
        using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None)) { file.Write(data, 0, data.Length); file.Flush(true); }
        if (File.Exists(Journal)) File.Replace(temp, Journal, null); else File.Move(temp, Journal);
    }
    static void Restore(Dictionary<string, object> journal)
    {
        string app = Text(journal, "appDir"), backup = Text(journal, "backup"), suffix = Text(journal, "tempSuffix");
        if (String.IsNullOrEmpty(app) || String.IsNullOrEmpty(backup) || !Inside(Updates, backup) || !Regex.IsMatch(suffix ?? "", @"^\.jku-[0-9a-f]{8}$")) throw new InvalidDataException("Invalid recovery journal.");
        foreach (var relative in Files(journal)) {
            var target = SafePath(app, relative);
            var original = SafePath(Path.Combine(backup, "files"), relative);
            var temporary = SafePath(app, relative + suffix);
            if (File.Exists(original)) AtomicCopy(original, target, temporary);
            else if (File.Exists(target)) File.Delete(target);
            if (File.Exists(temporary)) File.Delete(temporary);
        }
        File.Delete(Journal);
    }
    static void StartApp(string app, string arguments)
    {
        Process.Start(new ProcessStartInfo { FileName = Path.Combine(app, "Jackalope.Desktop.exe"), Arguments = arguments, WorkingDirectory = app, UseShellExecute = false });
    }
    static string Quote(string s) { return "\"" + s.Replace("\"", "") + "\""; }
    internal static bool HasJournal() { return File.Exists(Journal); }
    internal static void StartHelper(string pending, int pid, string app, bool recovery)
    {
        string helperDir = Path.Combine(Updates, "helper");
        Directory.CreateDirectory(helperDir);
        string executable = Path.Combine(helperDir, "Jackalope.Desktop.exe");
        if (!recovery || !File.Exists(executable)) {
            foreach (var name in new[] { "Jackalope.Desktop.exe", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll" })
                File.Copy(Path.Combine(app, name), Path.Combine(helperDir, name), true);
        }
        Process.Start(new ProcessStartInfo { FileName = executable, Arguments = "--apply-update " + Quote(pending ?? Path.Combine(Updates, "pending.json")) + " " + pid, WorkingDirectory = helperDir, UseShellExecute = false });
    }
    internal static void ValidatePending(string pendingPath, string app)
    {
        if (!Inside(Updates, pendingPath)) throw new InvalidDataException("Invalid pending update path.");
        var pending = ReadJson(pendingPath);
        string target = Path.GetFullPath(Text(pending, "appDir"));
        string zip = Path.GetFullPath(Text(pending, "zip"));
        string expected = Text(pending, "sha256");
        if (!String.Equals(target.TrimEnd('\\'), Path.GetFullPath(app).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase) || !Inside(Updates, zip) || !Regex.IsMatch(expected ?? "", "^[0-9a-fA-F]{64}$") || !String.Equals(Hash(zip), expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Pending update failed validation.");
        SafePath(Updates, zip.Substring(Updates.TrimEnd('\\').Length + 1).Replace('\\', '/'));
    }
    internal static string PendingPath() { return Path.Combine(Updates, "pending.json"); }
    internal static bool IsMarkerPath(string marker) { return Inside(Updates, marker) && Path.GetFileName(marker).StartsWith("ready-", StringComparison.Ordinal); }
    internal static void Run(string pendingPath, int pid, bool showErrors = true)
    {
        string normalized = Updates.TrimEnd('\\').ToUpperInvariant();
        string mutexName;
        using (var hash = SHA256.Create()) mutexName = "Local\\Jackalope.Update." + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(normalized))).Replace("-", "");
        using (var mutex = new Mutex(false, mutexName)) {
            bool acquired;
            try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) return;
            try {
                using (var progress = showErrors ? new UpdateProgress() : null) RunLocked(pendingPath, pid, showErrors, progress);
            } finally { mutex.ReleaseMutex(); }
        }
    }
    static void DeleteStage(string staging)
    {
        if (!String.IsNullOrEmpty(staging) && Inside(Updates, staging) && Path.GetFileName(staging).StartsWith("stage-", StringComparison.Ordinal) && Directory.Exists(staging)) {
            if ((File.GetAttributes(staging) & FileAttributes.ReparsePoint) != 0) throw new IOException("Refusing to remove linked staging directory.");
            Directory.Delete(staging, true);
        }
    }
    static void PruneBackups(string keep)
    {
        string keepRoot = Directory.GetParent(keep).FullName;
        foreach (string dir in Directory.GetDirectories(Updates, "backup-*")) {
            if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0) continue;
            if (!String.Equals(dir, keepRoot, StringComparison.OrdinalIgnoreCase)) { Directory.Delete(dir, true); continue; }
            foreach (string child in Directory.GetDirectories(dir)) {
                if (!String.Equals(child, keep, StringComparison.OrdinalIgnoreCase) && (File.GetAttributes(child) & FileAttributes.ReparsePoint) == 0) Directory.Delete(child, true);
            }
        }
    }
    static void RunLocked(string pendingPath, int pid, bool showErrors, UpdateProgress progress)
    {
        Directory.CreateDirectory(Updates);
        string app = null, staging = null;
        try {
            if (pid > 0) { try { using (var old = Process.GetProcessById(pid)) { if (!old.WaitForExit(60000)) throw new IOException("The previous app did not close."); } } catch (ArgumentException) {} }
            foreach (var stale in Directory.GetDirectories(Updates, "stage-*")) DeleteStage(stale);
            if (HasJournal()) {
                if (progress != null) progress.ShowRestoring();
                var previous = ReadJson(Journal);
                app = Text(previous, "appDir");
                staging = Text(previous, "staging");
                Restore(previous);
                WriteLog("Recovered interrupted update.");
                StartApp(app, "");
                return;
            }
            if (!Inside(Updates, pendingPath)) throw new InvalidDataException("Pending file is outside the updates folder.");
            var pending = ReadJson(pendingPath);
            app = Path.GetFullPath(Text(pending, "appDir"));
            string zip = Path.GetFullPath(Text(pending, "zip"));
            string expected = Text(pending, "sha256"), version = Text(pending, "version");
            if (!Inside(Updates, zip) || !Regex.IsMatch(expected ?? "", "^[0-9a-fA-F]{64}$") || !String.Equals(Hash(zip), expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Update checksum mismatch or invalid update path.");
            SafePath(Updates, zip.Substring(Updates.TrimEnd('\\').Length + 1).Replace('\\', '/'));
            if (!Regex.IsMatch(version ?? "", @"^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$")) throw new InvalidDataException("Invalid update version.");
            staging = Path.Combine(Updates, "stage-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            string backup = null;
            Directory.CreateDirectory(staging);
            string[] newFiles;
            long bytes = 0;
            using (var archive = ZipFile.OpenRead(zip)) {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in archive.Entries) {
                    if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                    if (!seen.Add(entry.FullName)) throw new InvalidDataException("Duplicate ZIP entry.");
                    string target = SafePath(staging, entry.FullName);
                    SafePath(app, entry.FullName);
                    bytes = checked(bytes + entry.Length);
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    entry.ExtractToFile(target);
                }
                var manifest = ReadJson(Path.Combine(staging, "release-manifest.json"));
                if (!String.Equals(Text(manifest, "version"), version, StringComparison.Ordinal)) throw new InvalidDataException("Release version mismatch.");
                newFiles = Files(manifest);
                var listed = new HashSet<string>(newFiles, StringComparer.OrdinalIgnoreCase);
                if (listed.Count != newFiles.Length || listed.Contains("release-manifest.json") || !listed.SetEquals(seen.Where(x => !x.Equals("release-manifest.json", StringComparison.OrdinalIgnoreCase)))) throw new InvalidDataException("Release manifest does not match ZIP.");
            }
            var allNew = newFiles.Concat(new[] { "release-manifest.json" }).ToArray();
            var oldManifestPath = Path.Combine(app, "release-manifest.json");
            var oldManifest = File.Exists(oldManifestPath) ? ReadJson(oldManifestPath) : null;
            var oldFiles = oldManifest != null ? Files(oldManifest) : new string[0];
            var oldVersion = oldManifest == null ? "unknown" : Text(oldManifest, "version");
            if (!Regex.IsMatch(oldVersion ?? "", @"^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$")) throw new InvalidDataException("Invalid old release version.");
            backup = Path.Combine(Updates, "backup-" + oldVersion, Guid.NewGuid().ToString("N").Substring(0, 8));
            var affected = allNew.Concat(oldFiles).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            long backupBytes = 0;
            foreach (var relative in affected) { var path = SafePath(app, relative); if (File.Exists(path)) backupBytes = checked(backupBytes + new FileInfo(path).Length); }
            string state = Path.Combine(app, ".jackalope");
            if (Directory.Exists(state)) backupBytes = checked(backupBytes + TreeSize(state, true));
            var appDrive = new DriveInfo(Path.GetPathRoot(app));
            var backupDrive = new DriveInfo(Path.GetPathRoot(Updates));
            if (String.Equals(appDrive.Name, backupDrive.Name, StringComparison.OrdinalIgnoreCase)) bytes = checked(bytes + backupBytes);
            if (appDrive.AvailableFreeSpace < bytes || backupDrive.AvailableFreeSpace < backupBytes) throw new IOException("Not enough disk space for the update and backup.");
            string probe = Path.Combine(app, ".jackalope-update-write-" + Guid.NewGuid().ToString("N"));
            using (File.Create(probe)) {} File.Delete(probe);
            Directory.CreateDirectory(backup);
            foreach (var relative in affected) {
                string source = SafePath(app, relative);
                if (!File.Exists(source)) continue;
                string target = SafePath(Path.Combine(backup, "files"), relative);
                Directory.CreateDirectory(Path.GetDirectoryName(target)); File.Copy(source, target);
                using (var file = new FileStream(target, FileMode.Open, FileAccess.Write, FileShare.None)) file.Flush(true);
            }
            if (Directory.Exists(state)) CopyTree(state, Path.Combine(backup, "state"), true);
            string tempSuffix = ".jku-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            foreach (var relative in affected) if (File.Exists(SafePath(app, relative + tempSuffix))) throw new IOException("Update temporary file already exists.");
            SaveJournal(new Dictionary<string, object> { { "appDir", app }, { "backup", backup }, { "files", affected }, { "tempSuffix", tempSuffix }, { "staging", staging } });
            foreach (var relative in allNew) {
                string target = SafePath(app, relative);
                AtomicCopy(SafePath(staging, relative), target, SafePath(app, relative + tempSuffix));
            }
            var keep = new HashSet<string>(allNew, StringComparer.OrdinalIgnoreCase);
            foreach (var relative in oldFiles) if (!keep.Contains(relative)) { string target = SafePath(app, relative); if (File.Exists(target)) File.Delete(target); }
            string marker = Path.Combine(Updates, "ready-" + Guid.NewGuid().ToString("N"));
            var updated = Process.Start(new ProcessStartInfo { FileName = Path.Combine(app, "Jackalope.Desktop.exe"), Arguments = "--update-marker " + Quote(marker), WorkingDirectory = app, UseShellExecute = false });
            var deadline = DateTime.UtcNow.AddSeconds(60);
            while (!File.Exists(marker) && !updated.HasExited && DateTime.UtcNow < deadline) Thread.Sleep(200);
            if (!File.Exists(marker)) {
                if (!updated.HasExited) { updated.Kill(); updated.WaitForExit(); }
                throw new IOException("Updated app did not become ready within 60 seconds.");
            }
            File.Delete(Journal);
            if (progress != null) progress.Dispose();
            WriteLog("Update completed: " + version);
            try { File.Delete(marker); File.Delete(zip); File.Delete(pendingPath); PruneBackups(backup); }
            catch (Exception cleanupError) { WriteLog("Cleanup failed: " + cleanupError); }
        } catch (Exception error) {
            try { WriteLog(error.ToString()); } catch {}
            bool restored = !HasJournal();
            if (!restored) { try { if (progress != null) progress.ShowRestoring(); var journal = ReadJson(Journal); app = Text(journal, "appDir"); Restore(journal); restored = true; } catch (Exception restoreError) { try { WriteLog("Recovery failed: " + restoreError); } catch {} } }
            if (restored && !String.IsNullOrEmpty(app)) { try { StartApp(app, ""); } catch (Exception startError) { try { WriteLog("Restart failed: " + startError); } catch {} } }
            if (progress != null) progress.Dispose();
            if (showErrors) MessageBox.Show("The update could not be completed. Details: " + Log, "Jackalope update", MessageBoxButtons.OK, MessageBoxIcon.Error);
        } finally {
            try { DeleteStage(staging); } catch (Exception cleanupError) { try { WriteLog("Stage cleanup failed: " + cleanupError); } catch {} }
        }
    }
}
