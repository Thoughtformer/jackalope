using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class NodeResolution
{
    public string Status;      // "bundled", "path", "too-old", "missing"
    public string NodePath;
    public string BundledDir;
    public int MajorVersion;
}

internal sealed class ServerStartFailureInfo
{
    public string Heading;
    public string Explanation;
    public string ReasonLine;
    public bool ExitedEarly;
}

internal static class NodeRuntime
{
    public const int MinimumMajorVersion = 24;
    public const string NodeDownloadUrl = "https://nodejs.org/en/download";
    public const string WebView2DownloadUrl = "https://developer.microsoft.com/microsoft-edge/webview2/";
    const long MaxLogBytes = 256 * 1024;

    public static int ParseNodeMajorVersion(string versionOutput)
    {
        if (String.IsNullOrWhiteSpace(versionOutput)) return 0;
        var match = Regex.Match(versionOutput.Trim(), @"^v?(\d+)\.");
        if (!match.Success) return 0;
        int major;
        return Int32.TryParse(match.Groups[1].Value, out major) ? major : 0;
    }

    public static NodeResolution ResolveNode(
        string exeDir,
        string pathEnv,
        Func<string, bool> fileExists,
        Func<string, int> probeMajorVersion)
    {
        if (fileExists == null) fileExists = File.Exists;
        if (probeMajorVersion == null) probeMajorVersion = ProbeNodeMajorVersion;

        if (!String.IsNullOrWhiteSpace(exeDir)) {
            var bundledDir = Path.Combine(exeDir, "runtime", "node");
            var bundledExe = Path.Combine(bundledDir, "node.exe");
            if (fileExists(bundledExe)) {
                var bundledMajor = 0;
                try { bundledMajor = probeMajorVersion(bundledExe); } catch {}
                return new NodeResolution {
                    Status = "bundled",
                    NodePath = bundledExe,
                    BundledDir = bundledDir,
                    MajorVersion = bundledMajor >= MinimumMajorVersion ? bundledMajor : MinimumMajorVersion,
                };
            }
        }

        int highestTooOld = 0;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!String.IsNullOrEmpty(pathEnv)) {
            foreach (var rawDir in pathEnv.Split(';')) {
                var dir = (rawDir ?? "").Trim().Trim('"');
                if (String.IsNullOrEmpty(dir)) continue;
                if (!seen.Add(dir)) continue;
                string candidate;
                try { candidate = Path.Combine(dir, "node.exe"); } catch { continue; }
                if (!fileExists(candidate)) continue;
                var major = 0;
                try { major = probeMajorVersion(candidate); } catch {}
                if (major >= MinimumMajorVersion) {
                    return new NodeResolution {
                        Status = "path",
                        NodePath = candidate,
                        BundledDir = null,
                        MajorVersion = major,
                    };
                }
                if (major > highestTooOld) highestTooOld = major;
            }
        }

        return new NodeResolution {
            Status = highestTooOld > 0 ? "too-old" : "missing",
            NodePath = null,
            BundledDir = null,
            MajorVersion = highestTooOld,
        };
    }

    public static NodeResolution ResolveNode(string exeDir)
    {
        return ResolveNode(exeDir, Environment.GetEnvironmentVariable("PATH"), File.Exists, ProbeNodeMajorVersion);
    }

    public static int ProbeNodeMajorVersion(string nodeExePath)
    {
        if (String.IsNullOrWhiteSpace(nodeExePath)) return 0;
        var info = new ProcessStartInfo {
            FileName = nodeExePath,
            Arguments = "-v",
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using (var proc = Process.Start(info)) {
            if (proc == null) return 0;
            // Wait first: ReadToEnd() would block forever on a hung node.exe and defeat the timeout.
            if (!proc.WaitForExit(3000)) {
                try { proc.Kill(); } catch {}
                return 0;
            }
            return ParseNodeMajorVersion(proc.StandardOutput.ReadToEnd());
        }
    }

    public static string GetToolsDir(string userDataDir)
    {
        return Path.Combine(userDataDir, "tools");
    }

    public static string BuildProcessPath(string existingPath, string bundledNodeDir, string toolsDir)
    {
        var entries = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        Action<string> addDir = (dir) => {
            var clean = (dir ?? "").Trim().Trim('"');
            if (String.IsNullOrEmpty(clean)) return;
            if (seen.Add(clean)) entries.Add(clean);
        };

        addDir(bundledNodeDir);
        addDir(toolsDir);
        if (!String.IsNullOrEmpty(existingPath)) {
            foreach (var part in existingPath.Split(';')) addDir(part);
        }
        return String.Join(";", entries.ToArray());
    }

    public static bool IsWebView2RuntimeInstalled()
    {
        try {
            var version = Microsoft.Web.WebView2.Core.CoreWebView2Environment.GetAvailableBrowserVersionString();
            if (!String.IsNullOrWhiteSpace(version)) return true;
        } catch {}

        var subKeys = new[] {
            @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        };
        foreach (var subKey in subKeys) {
            if (HasValidWebView2Version(Registry.LocalMachine, subKey)) return true;
        }
        if (HasValidWebView2Version(Registry.CurrentUser, @"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}")) {
            return true;
        }
        return false;
    }

    static bool HasValidWebView2Version(RegistryKey root, string subKey)
    {
        try {
            using (var key = root.OpenSubKey(subKey)) {
                if (key == null) return false;
                var pv = key.GetValue("pv") as string;
                return !String.IsNullOrWhiteSpace(pv) && pv.Trim() != "0.0.0.0";
            }
        } catch {
            return false;
        }
    }

    public static string GetStartupLogPath(string userDataDir)
    {
        return Path.Combine(userDataDir, "logs", "startup.log");
    }

    public static string RedactUserProfile(string text, string userProfile)
    {
        if (String.IsNullOrEmpty(text)) return "";
        var profile = !String.IsNullOrWhiteSpace(userProfile)
            ? userProfile.Trim().TrimEnd('\\', '/')
            : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\', '/');
        if (String.IsNullOrEmpty(profile)) return text;

        var escapedBack = Regex.Escape(profile);
        var result = Regex.Replace(text, escapedBack, "%USERPROFILE%", RegexOptions.IgnoreCase);
        var forward = profile.Replace('\\', '/');
        if (forward != profile) {
            result = Regex.Replace(result, Regex.Escape(forward), "%USERPROFILE%", RegexOptions.IgnoreCase);
        }
        return result;
    }

    public static void AppendStartupLog(string logPath, string message)
    {
        if (String.IsNullOrWhiteSpace(logPath) || String.IsNullOrWhiteSpace(message)) return;
        try {
            var dir = Path.GetDirectoryName(logPath);
            if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            if (File.Exists(logPath) && new FileInfo(logPath).Length >= MaxLogBytes) {
                var backup = logPath + ".1";
                if (File.Exists(backup)) File.Delete(backup);
                File.Move(logPath, backup);
            }
            var safe = RedactUserProfile(message.Replace("\r", " ").Replace("\n", " ").Trim(), null);
            var line = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ") + " " + safe + Environment.NewLine;
            File.AppendAllText(logPath, line, new UTF8Encoding(false));
        } catch {}
    }

    public static string ReadStartupLogTail(string logPath, int maxLines)
    {
        try {
            if (String.IsNullOrWhiteSpace(logPath) || !File.Exists(logPath)) return "";
            var allLines = File.ReadAllLines(logPath, Encoding.UTF8);
            var start = Math.Max(0, allLines.Length - Math.Max(1, maxLines));
            var sb = new StringBuilder();
            for (var i = start; i < allLines.Length; i++) {
                if (sb.Length > 0) sb.AppendLine();
                sb.Append(RedactUserProfile(allLines[i], null));
            }
            return sb.ToString();
        } catch {
            return "";
        }
    }

    public static string ParsePlainReasonLine(string output, string userProfile)
    {
        if (String.IsNullOrWhiteSpace(output)) return "";
        var lines = output.Split(new[] { "\r\n", "\n", "\r" }, StringSplitOptions.RemoveEmptyEntries);
        foreach (var raw in lines) {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            line = Regex.Replace(line, @"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\s+", "");
            if (line.StartsWith("[server] ", StringComparison.OrdinalIgnoreCase)) {
                line = line.Substring(9).Trim();
            }
            var match = Regex.Match(line, @"^(?:[A-Za-z]*Error):\s*(.+)$");
            if (match.Success && !String.IsNullOrWhiteSpace(match.Groups[1].Value)) {
                return RedactUserProfile(line, userProfile);
            }
        }
        return "";
    }

    public static ServerStartFailureInfo DescribeServerStartFailure(
        bool processExited,
        int? exitCode,
        string serverOutput,
        string userProfile)
    {
        var reason = ParsePlainReasonLine(serverOutput, userProfile);
        if (processExited) {
            var codeNote = exitCode.HasValue ? " (exit code " + exitCode.Value + ")" : "";
            var explanation = !String.IsNullOrWhiteSpace(reason)
                ? "The local server exited before the window could open" + codeNote + "." + Environment.NewLine + Environment.NewLine + reason
                : "The local server exited before the window could open" + codeNote + ". Open technical details or the log folder below to inspect what happened.";
            return new ServerStartFailureInfo {
                Heading = "Jackalope's server stopped while starting",
                Explanation = explanation,
                ReasonLine = reason,
                ExitedEarly = true,
            };
        }
        return new ServerStartFailureInfo {
            Heading = "J.A.C.K.A.L.O.P.E. could not start its local server",
            Explanation = "The local workbench server did not respond in time. Try closing any stuck Jackalope processes and opening the app again, or re-extract the release ZIP.",
            ReasonLine = reason,
            ExitedEarly = false,
        };
    }

    public static void ShowStartupErrorDialog(
        string heading,
        string explanation,
        string detailsText,
        string downloadUrl,
        string logPath)
    {
        var safeLogPath = RedactUserProfile(logPath ?? "", null);
        var safeDetails = RedactUserProfile(detailsText ?? "", null);
        var hasDetails = !String.IsNullOrWhiteSpace(safeDetails);
        var logDir = !String.IsNullOrWhiteSpace(logPath) ? Path.GetDirectoryName(logPath) : null;

        var copyPayload = new StringBuilder();
        copyPayload.AppendLine("J.A.C.K.A.L.O.P.E. Startup Details");
        copyPayload.AppendLine("Issue: " + heading);
        copyPayload.AppendLine("OS: " + Environment.OSVersion.VersionString);
        if (!String.IsNullOrWhiteSpace(safeLogPath)) copyPayload.AppendLine("Startup log: " + safeLogPath);
        if (hasDetails) {
            copyPayload.AppendLine();
            copyPayload.AppendLine(safeDetails);
        }
        var copyText = RedactUserProfile(copyPayload.ToString().Trim(), null);

        var collapsedHeight = hasDetails ? 256 : 230;
        var expandedHeight = 410;

        using (var form = new Form()) {
            form.Text = "J.A.C.K.A.L.O.P.E.";
            form.StartPosition = FormStartPosition.CenterScreen;
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.MaximizeBox = false;
            form.MinimizeBox = false;
            form.ShowInTaskbar = true;
            form.ClientSize = new Size(560, collapsedHeight);
            form.BackColor = Color.FromArgb(18, 22, 20);
            form.ForeColor = Color.FromArgb(232, 238, 234);

            try { form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch {}

            var titleBox = new TextBox {
                Text = heading,
                Font = new Font("Segoe UI", 12f, FontStyle.Bold),
                BackColor = form.BackColor,
                ForeColor = Color.FromArgb(245, 249, 246),
                BorderStyle = BorderStyle.None,
                ReadOnly = true,
                TabStop = false,
                Location = new Point(20, 18),
                Size = new Size(520, 28),
            };
            form.Controls.Add(titleBox);

            var bodyBox = new TextBox {
                Text = explanation,
                Font = new Font("Segoe UI", 9.5f),
                BackColor = form.BackColor,
                ForeColor = Color.FromArgb(208, 218, 212),
                BorderStyle = BorderStyle.None,
                Multiline = true,
                ReadOnly = true,
                WordWrap = true,
                TabStop = false,
                ScrollBars = ScrollBars.Vertical,
                Location = new Point(20, 52),
                Size = new Size(520, 108),
            };
            form.Controls.Add(bodyBox);

            TextBox logBox = null;
            Button detailsToggle = null;
            if (hasDetails) {
                detailsToggle = new Button {
                    Text = "Show technical details",
                    Size = new Size(168, 26),
                    Location = new Point(20, 168),
                    FlatStyle = FlatStyle.System,
                };
                logBox = new TextBox {
                    Multiline = true,
                    ReadOnly = true,
                    ScrollBars = ScrollBars.Both,
                    WordWrap = false,
                    Font = new Font("Consolas", 8.5f),
                    BackColor = Color.FromArgb(10, 14, 12),
                    ForeColor = Color.FromArgb(196, 210, 200),
                    BorderStyle = BorderStyle.FixedSingle,
                    Location = new Point(20, 202),
                    Size = new Size(520, 148),
                    Text = safeDetails,
                    Visible = false,
                };
                form.Controls.Add(detailsToggle);
                form.Controls.Add(logBox);
            }

            var rightEdge = form.ClientSize.Width - 20;

            var closeButton = new Button {
                Text = "Close",
                DialogResult = DialogResult.OK,
                Size = new Size(80, 30),
                FlatStyle = FlatStyle.System,
            };
            form.Controls.Add(closeButton);
            form.AcceptButton = closeButton;
            form.CancelButton = closeButton;

            var copyButton = new Button {
                Text = "Copy details",
                Size = new Size(102, 30),
                FlatStyle = FlatStyle.System,
            };
            copyButton.Click += (s, e) => {
                try {
                    Clipboard.SetText(copyText);
                    copyButton.Text = "Copied!";
                } catch {}
            };
            form.Controls.Add(copyButton);

            Button openLogFolderButton = null;
            if (!String.IsNullOrWhiteSpace(logDir)) {
                openLogFolderButton = new Button {
                    Text = "Open log folder",
                    Size = new Size(118, 30),
                    FlatStyle = FlatStyle.System,
                };
                openLogFolderButton.Click += (s, e) => {
                    try {
                        Directory.CreateDirectory(logDir);
                        Process.Start(new ProcessStartInfo {
                            FileName = "explorer.exe",
                            Arguments = "\"" + logDir + "\"",
                            UseShellExecute = false,
                            CreateNoWindow = true,
                            WindowStyle = ProcessWindowStyle.Hidden,
                        });
                    } catch {}
                };
                form.Controls.Add(openLogFolderButton);
            }

            Button downloadButton = null;
            if (!String.IsNullOrWhiteSpace(downloadUrl)) {
                downloadButton = new Button {
                    Text = "Open the download page",
                    Size = new Size(172, 30),
                    FlatStyle = FlatStyle.System,
                };
                downloadButton.Click += (s, e) => {
                    try {
                        Process.Start(new ProcessStartInfo {
                            FileName = downloadUrl,
                            UseShellExecute = true,
                        });
                    } catch {}
                };
                form.Controls.Add(downloadButton);
            }

            Action layoutButtons = () => {
                var buttonTop = form.ClientSize.Height - 46;
                closeButton.Location = new Point(rightEdge - closeButton.Width, buttonTop);
                copyButton.Location = new Point(closeButton.Left - copyButton.Width - 8, buttonTop);
                var leftX = 20;
                if (downloadButton != null) {
                    downloadButton.Location = new Point(leftX, buttonTop);
                    leftX += downloadButton.Width + 8;
                }
                if (openLogFolderButton != null) {
                    openLogFolderButton.Location = new Point(leftX, buttonTop);
                }
            };

            if (detailsToggle != null && logBox != null) {
                detailsToggle.Click += (s, e) => {
                    var show = !logBox.Visible;
                    logBox.Visible = show;
                    detailsToggle.Text = show ? "Hide technical details" : "Show technical details";
                    form.ClientSize = new Size(form.ClientSize.Width, show ? expandedHeight : collapsedHeight);
                    layoutButtons();
                };
            }

            layoutButtons();
            form.ShowDialog();
        }
    }
}
