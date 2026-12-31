using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

sealed class WorkbenchHost : Form
{
    const int WindowStyle = -16;
    const int ChildStyle = 0x40000000;
    const int BorderAndPopupStyles = unchecked((int)0x80CF0000);
    const uint AsyncWindowPos = 0x4000;
    const uint RefreshFrame = 0x0020 | 0x0010 | 0x0004 | 0x0002 | 0x0001;
    readonly Uri origin;
    readonly string workspace;
    // A popup window attached to another window's server must not shut that server down when it closes.
    readonly bool viewerOnly;
    readonly WebView2 workbench = new WebView2 { Dock = DockStyle.Fill };
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Dictionary<string, DockedChat> chats = new Dictionary<string, DockedChat>();
    readonly Dictionary<string, Rectangle> slots = new Dictionary<string, Rectangle>();
    readonly Dictionary<string, object> pendingChats = new Dictionary<string, object>();
    readonly bool nativeFrame = WindowChromeHitTest.IsNativeFrameEnabled(Environment.GetEnvironmentVariable("JACKALOPE_NATIVE_FRAME"));
    ChromeRects chromeRects = new ChromeRects();
    bool maxButtonPressed;
    bool maxButtonHovered;
    bool closingForm;
    bool shutdownFinished;
    bool restartPromptOpen;
    Process ownedServer;
    string sessionBootstrapUrl;
    string serverProjectRoot;
    NodeResolution serverNode;
    string serverToolsDir;
    string serverStartupLogPath;
    Queue<string> ownedServerLogs;
    object ownedServerLogLock;
    Rectangle updatePill;
    readonly List<Rectangle> menus = new List<Rectangle>();
    readonly string userDataDir = ThemedIcon.GetUserDataDir(Environment.GetEnvironmentVariable("JACKALOPE_USER_DATA_DIR"), null);
    string currentIconPath;
    NotifyIcon trayIcon;
    IntPtr dynamicIconHandle;
    Icon dynamicIcon;

    sealed class DockedChat
    {
        public Panel Panel;
        public IntPtr Window;
        public string SkinPath;
        public string Browser;
        public ChatProcess Process;
        public int OriginalStyle;
        public int RepaintGeneration;
        public Size DockedSize;
        public string Clip = "";
        public bool NeedsRepaint;
    }

    sealed class ChatOpenTrace
    {
        public string Browser;
        public string Executable;
        public string Args;
        public string Url;
        public string ProfileStore;
        public uint LaunchedPid;
        public long ElapsedMs;
        public string Decision;
        public readonly List<string> Progress = new List<string>();
        public readonly List<string> Candidates = new List<string>();
    }

    sealed class BrowserPanel : Panel
    {
        public IntPtr BrowserWindow;

        protected override void WndProc(ref Message message)
        {
            const int ParentNotify = 0x0210;
            const int LeftButtonDown = 0x0201;
            if (message.Msg == ParentNotify && (message.WParam.ToInt64() & 0xffff) == LeftButtonDown && IsWindow(BrowserWindow)) {
                uint process;
                var browserThread = GetWindowThreadProcessId(BrowserWindow, out process);
                var currentThread = GetCurrentThreadId();
                var attached = browserThread != 0 && browserThread != currentThread && AttachThreadInput(currentThread, browserThread, true);
                try { SetFocus(BrowserWindow); }
                finally { if (attached) AttachThreadInput(currentThread, browserThread, false); }
            }
            base.WndProc(ref message);
        }
    }

    const string AppUserModelId = "Thoughtformer.Jackalope.Desktop";

    static Mutex instanceMutex;

    // One main window per user data folder. Tests and showcase runs use their own folder
    // (JACKALOPE_USER_DATA_DIR), so they can still run beside the everyday app.
    static bool ClaimInstance()
    {
        var dir = Path.GetFullPath(ThemedIcon.GetUserDataDir(Environment.GetEnvironmentVariable("JACKALOPE_USER_DATA_DIR"), null));
        string key;
        using (var sha = SHA256.Create())
            key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(dir.TrimEnd('\\').ToUpperInvariant()))).Replace("-", "");
        var name = "Local\\" + AppUserModelId + "." + key;
        bool first;
        instanceMutex = new Mutex(true, name, out first);
        if (!first)
            MessageBox.Show("J.A.C.K.A.L.O.P.E. is already running. Close the existing window before opening another.",
                "J.A.C.K.A.L.O.P.E.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return first;
    }

    [STAThread] static void Start(string[] args)
    {
        try { SetCurrentProcessExplicitAppUserModelID(AppUserModelId); } catch {}
        EnableDpiAwareness();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        bool viewer = args.Length == 3 && args[2] == "--viewer";
        if ((args.Length == 2 || viewer) && !args[0].StartsWith("--", StringComparison.Ordinal)) {
            Uri directOrigin;
            if (!Uri.TryCreate(args[0], UriKind.Absolute, out directOrigin) ||
                directOrigin.Scheme != "http" || directOrigin.Host != "127.0.0.1" || directOrigin.AbsolutePath != "/") return;
            if (!viewer && !ClaimInstance()) return;
            var directHost = new WorkbenchHost(directOrigin, Path.GetFullPath(args[1]), viewer);
            directHost.sessionBootstrapUrl = ReadBootstrapUrlOnce(directOrigin);
            Application.Run(directHost);
            return;
        }

        bool showcaseMode = false;
        bool resetShowcase = false;
        string showcaseDataDirArg = null;
        string showcaseProjectArg = null;
        string positionalWorkspaceArg = null;
        string updateMarker = null;
        for (int i = 0; i < args.Length; i++) {
            var a = args[i];
            if (a == "--showcase") { showcaseMode = true; }
            else if (a == "--reset-showcase") { resetShowcase = true; }
            else if (a == "--data-dir" && i + 1 < args.Length) { showcaseDataDirArg = args[++i]; }
            else if (a == "--showcase-project" && i + 1 < args.Length) { showcaseProjectArg = args[++i]; }
            else if (a == "--update-marker" && i + 1 < args.Length) { updateMarker = args[++i]; if (!UpdateApply.IsMarkerPath(updateMarker)) return; }
            else if (!a.StartsWith("--", StringComparison.Ordinal) && positionalWorkspaceArg == null) { positionalWorkspaceArg = a; }
            else { return; }
        }

        var baseUserDataDir = ThemedIcon.GetUserDataDir(Environment.GetEnvironmentVariable("JACKALOPE_USER_DATA_DIR"), null);
        if (showcaseMode) {
            var resolvedShowcaseDir = !String.IsNullOrWhiteSpace(showcaseDataDirArg)
                ? Path.GetFullPath(showcaseDataDirArg)
                : Path.Combine(baseUserDataDir, "showcase");
            Environment.SetEnvironmentVariable("JACKALOPE_SHOWCASE", "1");
            Environment.SetEnvironmentVariable("JACKALOPE_SHOWCASE_DATA_DIR", resolvedShowcaseDir);
            if (!String.IsNullOrWhiteSpace(showcaseProjectArg))
                Environment.SetEnvironmentVariable("JACKALOPE_SHOWCASE_PROJECT", Path.GetFullPath(showcaseProjectArg));
            if (resetShowcase) Environment.SetEnvironmentVariable("JACKALOPE_RESET_SHOWCASE", "1");
            Environment.SetEnvironmentVariable("JACKALOPE_USER_DATA_DIR", resolvedShowcaseDir);
        }

        if (!ClaimInstance()) return;

        var startupUserDataDir = ThemedIcon.GetUserDataDir(Environment.GetEnvironmentVariable("JACKALOPE_USER_DATA_DIR"), null);
        var startupLogPath = NodeRuntime.GetStartupLogPath(startupUserDataDir);
        var exeDir = AppDomain.CurrentDomain.BaseDirectory;

        var projectRoot = FindProjectRoot(exeDir);
        if (projectRoot == null) {
            NodeRuntime.AppendStartupLog(startupLogPath, "Startup failed: could not locate src\\server.mjs from " + exeDir);
            NodeRuntime.ShowStartupErrorDialog(
                "Installation is incomplete",
                "J.A.C.K.A.L.O.P.E. could not find its application files (src\\server.mjs). Please extract the entire release ZIP into a folder and run Jackalope.Desktop.exe from there.",
                NodeRuntime.ReadStartupLogTail(startupLogPath, 10),
                null,
                startupLogPath);
            return;
        }

        if (!NodeRuntime.IsWebView2RuntimeInstalled()) {
            NodeRuntime.AppendStartupLog(startupLogPath, "Startup failed: Microsoft Edge WebView2 Runtime is not installed.");
            NodeRuntime.ShowStartupErrorDialog(
                "Microsoft Edge WebView2 Runtime is required",
                "J.A.C.K.A.L.O.P.E. needs the Microsoft Edge WebView2 Runtime to display its window. Click 'Open the download page' to install the Evergreen Standalone Installer, then open Jackalope again.",
                null,
                NodeRuntime.WebView2DownloadUrl,
                startupLogPath);
            return;
        }

        var nodeResolution = NodeRuntime.ResolveNode(exeDir);
        if (nodeResolution.Status != "bundled" && nodeResolution.Status != "path") {
            var isTooOld = nodeResolution.Status == "too-old";
            NodeRuntime.AppendStartupLog(startupLogPath, isTooOld
                ? "Startup failed: Node.js on PATH is v" + nodeResolution.MajorVersion + " (requires >= " + NodeRuntime.MinimumMajorVersion + ") and bundled runtime\\node\\node.exe was not found."
                : "Startup failed: bundled runtime\\node\\node.exe was not found and no Node.js >= " + NodeRuntime.MinimumMajorVersion + " was found on PATH.");
            var heading = isTooOld
                ? "Node.js " + NodeRuntime.MinimumMajorVersion + " or newer is required"
                : "Node.js runtime is missing";
            var explanation = isTooOld
                ? "This installation is missing its bundled Node.js runtime and the Node.js found on this computer (v" + nodeResolution.MajorVersion + ") is too old. If you downloaded the release ZIP, please re-extract the full ZIP. If you are running from a git clone, install Node.js " + NodeRuntime.MinimumMajorVersion + " or newer."
                : "This installation is incomplete: the bundled Node.js runtime was not found. If you downloaded the release ZIP, please re-extract the full ZIP. If you are running from a git clone, install Node.js " + NodeRuntime.MinimumMajorVersion + " or newer.";
            NodeRuntime.ShowStartupErrorDialog(
                heading,
                explanation,
                null,
                NodeRuntime.NodeDownloadUrl,
                startupLogPath);
            return;
        }

        NodeRuntime.AppendStartupLog(startupLogPath, "Resolved Node (" + nodeResolution.Status + ", v" + nodeResolution.MajorVersion + "): " + nodeResolution.NodePath);
        var workspaceRoot = showcaseMode
            ? (!String.IsNullOrWhiteSpace(showcaseProjectArg) ? Path.GetFullPath(showcaseProjectArg) : @"C:\Projects\jackalope-demo")
            : (positionalWorkspaceArg != null && Directory.Exists(positionalWorkspaceArg) ? Path.GetFullPath(positionalWorkspaceArg) : projectRoot);
        var port = FindFreeLoopbackPort();
        var origin = new Uri("http://127.0.0.1:" + port + "/");

        if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("JACKALOPE_API_TOKEN"))) {
            var bytes = new byte[32];
            using (var rng = new RNGCryptoServiceProvider()) rng.GetBytes(bytes);
            var sb = new StringBuilder(64);
            foreach (var b in bytes) sb.Append(b.ToString("x2"));
            Environment.SetEnvironmentVariable("JACKALOPE_API_TOKEN", sb.ToString());
        }

        var toolsDir = NodeRuntime.GetToolsDir(startupUserDataDir);
        var serverLogs = new Queue<string>();
        var serverLogLock = new object();
        var bootstrapHolder = new string[1];
        Process server = null;
        WorkbenchHost host = null;
        try {
            server = StartHiddenNodeServer(projectRoot, port, nodeResolution, toolsDir, startupLogPath, serverLogs, serverLogLock, bootstrapHolder);
            if (!WaitForServerReady(origin, server, 20000) || !WaitForBootstrapUrl(server, bootstrapHolder, 5000)) {
                var exitedEarly = server == null || server.HasExited;
                int? exitCode = null;
                if (server != null && server.HasExited) {
                    try { server.WaitForExit(300); } catch {}
                    try { exitCode = server.ExitCode; } catch {}
                }
                NodeRuntime.AppendStartupLog(startupLogPath, exitedEarly
                    ? "Startup failed: local server exited early while starting" + (exitCode.HasValue ? " (exit code " + exitCode.Value + ")" : "") + "."
                    : "Startup failed: local server did not become ready on port " + port + ".");
                string tail;
                lock (serverLogLock) {
                    tail = serverLogs.Count > 0
                        ? String.Join(Environment.NewLine, serverLogs.ToArray())
                        : NodeRuntime.ReadStartupLogTail(startupLogPath, 15);
                }
                var failure = NodeRuntime.DescribeServerStartFailure(exitedEarly, exitCode, tail, null);
                NodeRuntime.ShowStartupErrorDialog(
                    failure.Heading,
                    failure.Explanation,
                    tail,
                    null,
                    startupLogPath);
                return;
            }
            if (updateMarker != null) File.WriteAllText(updateMarker, "ready");
            host = new WorkbenchHost(origin, workspaceRoot);
            host.OwnServer(server, bootstrapHolder[0], projectRoot, nodeResolution, toolsDir, startupLogPath, serverLogs, serverLogLock);
            Application.Run(host);
        } catch (Exception error) {
            NodeRuntime.AppendStartupLog(startupLogPath, "Startup exception (" + error.GetType().Name + "): " + error.Message);
            NodeRuntime.ShowStartupErrorDialog(
                "J.A.C.K.A.L.O.P.E. could not start",
                "An unexpected error prevented Jackalope from starting. Re-extract the release ZIP or use 'Copy details' below to share the startup log.",
                NodeRuntime.ReadStartupLogTail(startupLogPath, 15),
                null,
                startupLogPath);
        } finally {
            if (host != null && host.ownedServer != null) server = host.ownedServer;
            if (server != null) {
                try {
                    if (!server.HasExited && !server.WaitForExit(1500)) { server.Kill(); server.WaitForExit(); }
                } catch {}
                server.Dispose();
            }
        }
    }

    static string FindProjectRoot(string startDir)
    {
        var dir = new DirectoryInfo(startDir);
        while (dir != null) {
            if (File.Exists(Path.Combine(dir.FullName, "src", "server.mjs"))) return dir.FullName;
            dir = dir.Parent;
        }
        return null;
    }

    static int FindFreeLoopbackPort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        try {
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        } finally {
            listener.Stop();
        }
    }

    static Process StartHiddenNodeServer(
        string projectRoot,
        int port,
        NodeResolution nodeResolution,
        string toolsDir,
        string startupLogPath,
        Queue<string> serverLogs,
        object serverLogLock,
        string[] bootstrapHolder)
    {
        var script = "import { writeSync } from 'node:fs'; import { startWorkspace } from './src/server.mjs'; const workspace = await startWorkspace({ port: " + port + " }); writeSync(1, workspace.bootstrapUrl + '\\n');";
        var info = new ProcessStartInfo {
            FileName = nodeResolution.NodePath,
            Arguments = "--input-type=module -e " + Quote(script),
            WorkingDirectory = projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        var currentPath = info.EnvironmentVariables.ContainsKey("PATH")
            ? info.EnvironmentVariables["PATH"]
            : Environment.GetEnvironmentVariable("PATH");
        info.EnvironmentVariables["PATH"] = NodeRuntime.BuildProcessPath(currentPath, nodeResolution.BundledDir, toolsDir);
        // Lets the server notice if this window process disappears without a clean shutdown.
        info.EnvironmentVariables["JACKALOPE_HOST_PID"] = Process.GetCurrentProcess().Id.ToString();

        var proc = Process.Start(info);
        if (proc != null) {
            try { proc.StandardInput.Close(); } catch {}
            Action<string> capture = (line) => {
                if (String.IsNullOrWhiteSpace(line)) return;
                if (line.IndexOf("/auth?n=", StringComparison.OrdinalIgnoreCase) >= 0) {
                    var trimmed = line.Trim();
                    if (trimmed.StartsWith("http://127.0.0.1:", StringComparison.OrdinalIgnoreCase)) {
                        lock (bootstrapHolder) { bootstrapHolder[0] = trimmed; }
                    }
                    return;
                }
                if (line.IndexOf("JACKALOPE_API_TOKEN", StringComparison.OrdinalIgnoreCase) >= 0) return;
                var redacted = NodeRuntime.RedactUserProfile(line, null);
                NodeRuntime.AppendStartupLog(startupLogPath, "[server] " + redacted);
                lock (serverLogLock) {
                    serverLogs.Enqueue(redacted);
                    while (serverLogs.Count > 15) serverLogs.Dequeue();
                }
            };
            proc.OutputDataReceived += (s, e) => capture(e.Data);
            proc.ErrorDataReceived += (s, e) => capture(e.Data);
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
        }
        return proc;
    }

    static bool WaitForServerReady(Uri origin, Process server, int timeoutMs)
    {
        var deadline = Environment.TickCount + timeoutMs;
        while (Environment.TickCount < deadline) {
            if (server == null || server.HasExited) return false;
            try {
                using (var client = new WebClient { Encoding = Encoding.UTF8 }) {
                    var html = client.DownloadString(origin);
                    if (html != null && html.IndexOf("workbench-panes", StringComparison.Ordinal) >= 0) return true;
                }
            } catch {}
            Thread.Sleep(150);
        }
        return false;
    }

    static bool WaitForBootstrapUrl(Process server, string[] bootstrapHolder, int timeoutMs)
    {
        var deadline = Environment.TickCount + timeoutMs;
        while (Environment.TickCount < deadline) {
            if (server == null || server.HasExited) return false;
            lock (bootstrapHolder) {
                if (!String.IsNullOrEmpty(bootstrapHolder[0])) return true;
            }
            Thread.Sleep(50);
        }
        return false;
    }

    static string ReadBootstrapUrlOnce(Uri origin)
    {
        var raw = Environment.GetEnvironmentVariable("JACKALOPE_BOOTSTRAP_URL");
        Environment.SetEnvironmentVariable("JACKALOPE_BOOTSTRAP_URL", null);
        Uri bootstrap;
        if (String.IsNullOrEmpty(raw) || origin == null) return null;
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out bootstrap)) return null;
        if (bootstrap.Scheme != "http" || bootstrap.Host != "127.0.0.1") return null;
        if (bootstrap.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority)) return null;
        if (!String.Equals(bootstrap.AbsolutePath, "/auth", StringComparison.OrdinalIgnoreCase)) return null;
        return bootstrap.AbsoluteUri;
    }

    void OwnServer(
        Process server,
        string bootstrapUrl,
        string projectRoot,
        NodeResolution nodeResolution,
        string toolsDir,
        string startupLogPath,
        Queue<string> serverLogs,
        object serverLogLock)
    {
        ownedServer = server;
        sessionBootstrapUrl = bootstrapUrl;
        serverProjectRoot = projectRoot;
        serverNode = nodeResolution;
        serverToolsDir = toolsDir;
        serverStartupLogPath = startupLogPath;
        ownedServerLogs = serverLogs;
        ownedServerLogLock = serverLogLock;
        WatchOwnedServer();
    }

    void WatchOwnedServer()
    {
        if (ownedServer == null) return;
        ownedServer.EnableRaisingEvents = true;
        ownedServer.Exited += OnOwnedServerExited;
        if (ownedServer.HasExited) OnOwnedServerExited(ownedServer, EventArgs.Empty);
    }

    void OnOwnedServerExited(object sender, EventArgs args)
    {
        if (closingForm || viewerOnly || restartPromptOpen) return;
        try {
            if (IsHandleCreated && !IsDisposed) BeginInvoke(new Action(OfferServerRestart));
        } catch (InvalidOperationException) {}
    }

    void OfferServerRestart()
    {
        if (closingForm || viewerOnly || restartPromptOpen || IsDisposed) return;
        restartPromptOpen = true;
        string tail = "";
        try {
            if (ownedServerLogs != null && ownedServerLogLock != null) {
                lock (ownedServerLogLock) {
                    if (ownedServerLogs.Count > 0) tail = String.Join(Environment.NewLine, ownedServerLogs.ToArray());
                }
            }
            if (String.IsNullOrEmpty(tail) && !String.IsNullOrEmpty(serverStartupLogPath))
                tail = NodeRuntime.ReadStartupLogTail(serverStartupLogPath, 15);
            if (!String.IsNullOrEmpty(serverStartupLogPath))
                NodeRuntime.AppendStartupLog(serverStartupLogPath, "Local server exited while the desktop window was open.");
            var answer = MessageBox.Show(this,
                "The Jackalope server stopped. Restart it?",
                "J.A.C.K.A.L.O.P.E.",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning);
            if (answer != DialogResult.Yes) {
                Close();
                return;
            }
            if (!RestartOwnedServer()) {
                NodeRuntime.ShowStartupErrorDialog(
                    "J.A.C.K.A.L.O.P.E. could not restart",
                    "The local server stopped and could not be started again. Close this window and open Jackalope again.",
                    tail,
                    null,
                    serverStartupLogPath);
                Close();
            }
        } finally {
            restartPromptOpen = false;
        }
    }

    bool RestartOwnedServer()
    {
        try {
            if (ownedServer != null) {
                try { ownedServer.Exited -= OnOwnedServerExited; } catch {}
                try { ownedServer.Dispose(); } catch {}
                ownedServer = null;
            }
            var bootstrapHolder = new string[1];
            var port = origin.Port;
            ownedServer = StartHiddenNodeServer(serverProjectRoot, port, serverNode, serverToolsDir, serverStartupLogPath, ownedServerLogs, ownedServerLogLock, bootstrapHolder);
            if (!WaitForServerReady(origin, ownedServer, 20000) || !WaitForBootstrapUrl(ownedServer, bootstrapHolder, 5000)) return false;
            sessionBootstrapUrl = bootstrapHolder[0];
            WatchOwnedServer();
            if (workbench.CoreWebView2 != null && !String.IsNullOrEmpty(sessionBootstrapUrl))
                workbench.CoreWebView2.Navigate(sessionBootstrapUrl);
            return true;
        } catch {
            return false;
        }
    }

    WorkbenchHost(Uri origin, string workspace, bool viewerOnly = false)
    {
        this.viewerOnly = viewerOnly;
        this.origin = origin;
        this.workspace = workspace;
        Text = Environment.GetEnvironmentVariable("JACKALOPE_SHOWCASE") == "1"
            ? "J.A.C.K.A.L.O.P.E. (showcase)"
            : "J.A.C.K.A.L.O.P.E.";
        ShowInTaskbar = true;
        try {
            var savedIco = ThemedIcon.ReadSavedIconPath(userDataDir);
            if (String.IsNullOrEmpty(savedIco)) {
                var legacyIco = Path.Combine(workspace, ".jackalope", "app-theme.ico");
                if (File.Exists(legacyIco)) savedIco = legacyIco;
            }
            if (!String.IsNullOrEmpty(savedIco) && File.Exists(savedIco)) {
                currentIconPath = savedIco;
                dynamicIcon = new Icon(savedIco);
                Icon = dynamicIcon;
            } else {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
        } catch {}
        BackColor = Color.FromArgb(17, 19, 24);
        FormBorderStyle = FormBorderStyle.Sizable;
        ControlBox = true;
        MinimizeBox = true;
        MaximizeBox = true;
        MinimumSize = new Size(480, 320);
        var currentScreen = Screen.FromPoint(Cursor.Position);
        var screen = currentScreen.WorkingArea;
        var width = Math.Min(1280, screen.Width);
        var height = Math.Min(800, screen.Height);
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(screen.Left + (screen.Width - width) / 2,
            screen.Top + (screen.Height - height) / 2, width, height);
        WindowState = FormWindowState.Maximized;
        Padding = Padding.Empty;
        HandleCreated += (sender, args) => {
            ApplyDwmFrame();
            ApplyWindowIconHandles();
            SyncWindowRelaunchProperties();
        };
        SizeChanged += (sender, args) => {
            if (inMoveSize && !sizingWindow) SetSizing(true);
            SetDrawing(WindowState != FormWindowState.Minimized);
            PostWindowState();
        };
        workbench.DefaultBackgroundColor = Color.FromArgb(17, 19, 24);
        Controls.Add(workbench);
        ResizeBegin += (sender, args) => inMoveSize = true;
        ResizeEnd += (sender, args) => {
            inMoveSize = false;
            if (!sizingWindow) return;
            SetSizing(false);
            UpdateDockedWindows();
        };
        WatchLinkWindows();
        Shown += async (sender, args) => {
            try {
                var environment = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(
                    userDataFolder: Path.Combine(workspace, ".jackalope", "desktop-workbench"),
                    // A minimized window draws nothing, but its timers must keep their normal pace.
                    options: new Microsoft.Web.WebView2.Core.CoreWebView2EnvironmentOptions(
                        "--disable-background-timer-throttling --disable-features=IntensiveWakeUpThrottling"));
                await workbench.EnsureCoreWebView2Async(environment);
                if (!nativeFrame) {
                    try { workbench.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true; } catch {}
                }
                // Hardening: the page is Jackalope's own UI, so it needs no browser tooling and asks for no
                // device permissions. Set JACKALOPE_DEVTOOLS=1 to bring the developer tools back.
                try {
                    var browserSettings = workbench.CoreWebView2.Settings;
                    browserSettings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("JACKALOPE_DEVTOOLS") == "1";
                    browserSettings.IsPasswordAutosaveEnabled = false;
                    browserSettings.IsGeneralAutofillEnabled = false;
                } catch {}
                workbench.CoreWebView2.PermissionRequested += (view, permission) => {
                    permission.State = Microsoft.Web.WebView2.Core.CoreWebView2PermissionState.Deny;
                    permission.Handled = true;
                };
                workbench.CoreWebView2.NavigationStarting += (view, navigation) => {
                    if (!SameOrigin(navigation.Uri) || IsApiUri(navigation.Uri)) navigation.Cancel = true;
                };
                workbench.CoreWebView2.NavigationCompleted += (view, nav) => PostWindowState();
                workbench.CoreWebView2.NewWindowRequested += (view, request) => {
                    request.Handled = true;
                    if (SameOrigin(request.Uri)) {
                        if (!IsApiUri(request.Uri)) Process.Start(new ProcessStartInfo {
                            FileName = Application.ExecutablePath,
                            Arguments = Quote(request.Uri) + " " + Quote(workspace) + " --viewer",
                            UseShellExecute = false,
                        });
                    } else {
                        // Links to other sites open in the default browser; only web URLs, never file: or custom schemes.
                        Uri external;
                        if (Uri.TryCreate(request.Uri, UriKind.Absolute, out external) &&
                            (external.Scheme == Uri.UriSchemeHttps || external.Scheme == Uri.UriSchemeHttp)) {
                            try { Process.Start(new ProcessStartInfo { FileName = external.AbsoluteUri, UseShellExecute = true }); } catch {}
                        }
                    }
                };
                workbench.CoreWebView2.WebMessageReceived += async (view, message) => {
                    if (!SameOrigin(message.Source)) return;
                    try { await HandleWorkbenchMessage(json.DeserializeObject(message.WebMessageAsJson) as Dictionary<string, object>); }
                    catch (Exception error) { Report(false, error.Message); }
                };
                // Bootstrap sets jackalope_session_<port> to the per-run session id, not the API token.
                var startUrl = !String.IsNullOrEmpty(sessionBootstrapUrl) ? sessionBootstrapUrl : origin.AbsoluteUri;
                workbench.CoreWebView2.Navigate(startUrl);
            } catch (Exception error) {
                var startupLogPath = NodeRuntime.GetStartupLogPath(userDataDir);
                NodeRuntime.AppendStartupLog(startupLogPath, "WebView2 startup failed (" + error.GetType().Name + "): " + error.Message);
                var missingRuntime = !NodeRuntime.IsWebView2RuntimeInstalled();
                NodeRuntime.ShowStartupErrorDialog(
                    missingRuntime ? "Microsoft Edge WebView2 Runtime is required" : "Could not initialize the desktop window",
                    missingRuntime
                        ? "J.A.C.K.A.L.O.P.E. needs the Microsoft Edge WebView2 Runtime to display its window. Click 'Open the download page' to install it, then open Jackalope again."
                        : "The embedded WebView2 browser could not start. Make sure Microsoft Edge WebView2 Runtime is installed and try again, or use 'Copy details' to inspect the startup log.",
                    NodeRuntime.ReadStartupLogTail(startupLogPath, 15),
                    NodeRuntime.WebView2DownloadUrl,
                    startupLogPath);
                Close();
            }
        };
        FormClosing += async (sender, args) => {
            if (shutdownFinished) return;
            args.Cancel = true;
            if (closingForm) return;
            closingForm = true;
            try { if (!viewerOnly) await RequestShutdown(); }
            finally { shutdownFinished = true; Close(); }
        };
        FormClosed += (sender, args) => {
            if (trayIcon != null) { trayIcon.Visible = false; trayIcon.Dispose(); trayIcon = null; }
            if (dynamicIcon != null) { dynamicIcon.Dispose(); dynamicIcon = null; }
            if (dynamicIconHandle != IntPtr.Zero) { DestroyIcon(dynamicIconHandle); dynamicIconHandle = IntPtr.Zero; }
            Hide();
            foreach (var chat in chats.Values) CloseChat(chat);
            // Whatever is left when Jackalope ends is ended by Windows; first give the browsers time to save sign-ins.
            var closing = Stopwatch.StartNew();
            foreach (var chat in chats.Values)
                if (chat.Process != null) chat.Process.WaitForExit(4000 - (int)closing.ElapsedMilliseconds);
        };
    }

    async Task RequestShutdown()
    {
        var request = (HttpWebRequest)WebRequest.Create(new Uri(origin, "api/control"));
        request.Method = "POST";
        request.ContentType = "application/json";
        request.Headers["Origin"] = origin.GetLeftPart(UriPartial.Authority);
        var token = Environment.GetEnvironmentVariable("JACKALOPE_API_TOKEN");
        if (!String.IsNullOrEmpty(token)) request.Headers["X-Jackalope-Token"] = token;
        var deadline = Task.Delay(30000);
        var shutdown = SendShutdown(request);
        if (await Task.WhenAny(shutdown, deadline) == deadline) {
            request.Abort();
            return;
        }
        try { await shutdown; }
        catch (WebException) {}
        catch (IOException) {}
    }

    async Task SendShutdown(HttpWebRequest request)
    {
        if (workbench.CoreWebView2 != null) {
            try {
                var flush = workbench.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('pagehide'))");
                if (await Task.WhenAny(flush, Task.Delay(250)) == flush) await flush;
            }
            catch (InvalidOperationException) {}
            catch (COMException) {}
        }
        var body = Encoding.UTF8.GetBytes("{\"action\":\"app.shutdown\"}");
        request.ContentLength = body.Length;
        using (var stream = await request.GetRequestStreamAsync()) await stream.WriteAsync(body, 0, body.Length);
        using (await request.GetResponseAsync()) {}
    }

    static byte[] BuildPngIco(byte[] pngBytes, int size)
    {
        var ico = new byte[22 + pngBytes.Length];
        ico[2] = 1; // type = ICO
        ico[4] = 1; // count = 1
        ico[6] = (byte)(size >= 256 ? 0 : size);
        ico[7] = (byte)(size >= 256 ? 0 : size);
        ico[10] = 1; // color planes
        ico[12] = 32; // bpp
        Buffer.BlockCopy(BitConverter.GetBytes(pngBytes.Length), 0, ico, 14, 4);
        Buffer.BlockCopy(BitConverter.GetBytes(22), 0, ico, 18, 4);
        Buffer.BlockCopy(pngBytes, 0, ico, 22, pngBytes.Length);
        return ico;
    }

    void ApplyWindowIconHandles()
    {
        if (!IsHandleCreated || Icon == null) return;
        try {
            SetClassLongPtr(Handle, -14, Icon.Handle);
            SetClassLongPtr(Handle, -34, Icon.Handle);
            SendMessage(Handle, 0x0080, (IntPtr)1, Icon.Handle); // ICON_BIG
            SendMessage(Handle, 0x0080, (IntPtr)0, Icon.Handle); // ICON_SMALL
        } catch {}
    }

    void SyncWindowRelaunchProperties()
    {
        if (!IsHandleCreated) return;
        var iconResource = !String.IsNullOrEmpty(currentIconPath) && File.Exists(currentIconPath)
            ? currentIconPath + ",0"
            : Application.ExecutablePath + ",0";
        ThemedIcon.ApplyWindowRelaunchProperties(
            Handle,
            AppUserModelId,
            Quote(Application.ExecutablePath),
            "J.A.C.K.A.L.O.P.E.",
            iconResource);
    }

    void UpdateShortcutIcons(string icoPath)
    {
        try {
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            dynamic shell = Activator.CreateInstance(shellType);
            var candidates = new List<string>();
            var rootLnk = Path.Combine(workspace, "Open JACKALOPE Desktop.lnk");
            if (File.Exists(rootLnk)) candidates.Add(rootLnk);
            foreach (var folder in new[] {
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs),
            }) {
                if (String.IsNullOrEmpty(folder)) continue;
                var candidate = Path.Combine(folder, "Open JACKALOPE Desktop.lnk");
                if (File.Exists(candidate)) candidates.Add(candidate);
            }
            var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            var pinDir = String.IsNullOrEmpty(appData) ? null : Path.Combine(appData, @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
            var exeFull = Path.GetFullPath(Application.ExecutablePath);
            if (!String.IsNullOrEmpty(pinDir) && Directory.Exists(pinDir)) {
                foreach (var lnk in Directory.GetFiles(pinDir, "*.lnk")) {
                    try {
                        dynamic pin = shell.CreateShortcut(lnk);
                        var target = (string)pin.TargetPath ?? "";
                        if (!String.IsNullOrEmpty(target) && String.Equals(Path.GetFullPath(target), exeFull, StringComparison.OrdinalIgnoreCase)) {
                            candidates.Add(lnk);
                        }
                    } catch {}
                }
            }
            var wanted = icoPath + ",0";
            foreach (var lnkPath in candidates) {
                try {
                    dynamic shortcut = shell.CreateShortcut(lnkPath);
                    if (!String.Equals((string)shortcut.IconLocation, wanted, StringComparison.OrdinalIgnoreCase)) {
                        shortcut.IconLocation = wanted;
                        shortcut.Save();
                        ThemedIcon.NotifyIconUpdated(lnkPath);
                    }
                } catch {}
            }
        } catch {}
    }

    void ApplyDynamicIcon(string base64Png, string theme, string chroma, string well)
    {
        try {
            var pngBytes = Convert.FromBase64String(base64Png);
            var icoBytes = BuildPngIco(pngBytes, 64);
            Icon nextIcon;
            using (var icoStream = new MemoryStream(icoBytes)) {
                nextIcon = new Icon(icoStream);
            }
            var prevIcon = dynamicIcon;
            dynamicIcon = nextIcon;
            Icon = nextIcon;
            ApplyWindowIconHandles();
            if (trayIcon != null) trayIcon.Icon = nextIcon;
            if (prevIcon != null) prevIcon.Dispose();

            var icoPath = ThemedIcon.GetThemedIconPath(userDataDir, theme, chroma);
            Directory.CreateDirectory(Path.GetDirectoryName(icoPath));
            var tmpPath = icoPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllBytes(tmpPath, icoBytes);
            if (File.Exists(icoPath)) File.Delete(icoPath);
            File.Move(tmpPath, icoPath);
            currentIconPath = icoPath;
            ThemedIcon.WriteIconSettings(userDataDir, theme, chroma, well, icoPath);
            SyncWindowRelaunchProperties();
            ThemedIcon.NotifyIconUpdated(icoPath);
            UpdateShortcutIcons(icoPath);
        } catch {}
    }

    static void EnableDpiAwareness()
    {
        try {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; // Per-Monitor V2
        } catch {}
        try { SetProcessDPIAware(); } catch {}
    }

    uint GetWindowDpi()
    {
        try {
            if (IsHandleCreated) {
                var dpi = GetDpiForWindow(Handle);
                if (dpi >= 96) return dpi;
            }
        } catch {}
        return 96;
    }

    int GetMetricForDpi(int index, uint dpi)
    {
        try { return GetSystemMetricsForDpi(index, dpi); }
        catch { return GetSystemMetrics(index); }
    }

    void ApplyDwmFrame()
    {
        if (!IsHandleCreated) return;
        try {
            int dark = 1;
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        } catch {}
        if (!nativeFrame) {
            try {
                var margins = new MARGINS { Left = 0, Right = 0, Top = 1, Bottom = 0 };
                DwmExtendFrameIntoClientArea(Handle, ref margins);
            } catch {}
        }
    }

    void ToggleMaximize()
    {
        const uint WM_SYSCOMMAND = 0x0112;
        const int SC_MAXIMIZE = 0xF030;
        const int SC_RESTORE = 0xF120;
        PostMessage(Handle, WM_SYSCOMMAND, (IntPtr)(IsZoomed(Handle) ? SC_RESTORE : SC_MAXIMIZE), IntPtr.Zero);
    }

    void SetMaxButtonHover(bool hovered)
    {
        if (maxButtonHovered == hovered) return;
        maxButtonHovered = hovered;
        if (workbench.CoreWebView2 == null || IsDisposed) return;
        try {
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {
                type = "window.maxHover",
                hovered,
            }));
        } catch {}
    }

    void TrackNonClientMouseLeave()
    {
        var tme = new TRACKMOUSEEVENT {
            cbSize = (uint)Marshal.SizeOf(typeof(TRACKMOUSEEVENT)),
            dwFlags = 0x00000010 | 0x00000002, // TME_NONCLIENT | TME_LEAVE
            hwndTrack = Handle,
            dwHoverTime = 0,
        };
        TrackMouseEvent(ref tme);
    }

    void PostWindowState()
    {
        if (workbench.CoreWebView2 == null || IsDisposed) return;
        try {
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {
                type = "window.state",
                maximized = WindowState == FormWindowState.Maximized,
                nativeFrame,
            }));
        } catch {}
    }

    protected override CreateParams CreateParams
    {
        get {
            var cp = base.CreateParams;
            // Keep WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
            // so Windows treats the window as a standard resizable/snappable top-level window.
            cp.Style |= 0x00CF0000;
            return cp;
        }
    }

    static bool IsAltSpaceSysCommand(int msg, IntPtr wParam, IntPtr lParam)
    {
        const int WM_SYSCOMMAND = 0x0112;
        const int SC_KEYMENU = 0xF100;
        return msg == WM_SYSCOMMAND && (wParam.ToInt32() & 0xFFF0) == SC_KEYMENU && lParam.ToInt32() == 0x20;
    }

    void PostAltSpaceAccelerator()
    {
        if (workbench.CoreWebView2 == null || IsDisposed) return;
        try {
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {
                type = "window.accelerator",
                key = " ",
                altKey = true,
            }));
        } catch {}
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == (Keys.Alt | Keys.Space)) {
            PostAltSpaceAccelerator();
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    protected override void WndProc(ref Message m)
    {
        if (IsAltSpaceSysCommand(m.Msg, m.WParam, m.LParam)) {
            PostAltSpaceAccelerator();
            m.Result = IntPtr.Zero;
            return;
        }

        if (nativeFrame) {
            base.WndProc(ref m);
            return;
        }

        const int WM_ACTIVATE = 0x0006;
        const int WM_NCCALCSIZE = 0x0083;
        const int WM_NCHITTEST = 0x0084;
        const int WM_NCMOUSEMOVE = 0x00A0;
        const int WM_NCLBUTTONDOWN = 0x00A1;
        const int WM_NCLBUTTONUP = 0x00A2;
        const int WM_NCMOUSELEAVE = 0x02A2;
        const int WM_DPICHANGED = 0x02E0;
        const int SM_CXSIZEFRAME = 32;
        const int SM_CYSIZEFRAME = 33;
        const int SM_CXPADDEDBORDER = 92;

        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero) {
            var ncc = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
            var dpi = GetWindowDpi();
            int frameX = GetMetricForDpi(SM_CXSIZEFRAME, dpi) + GetMetricForDpi(SM_CXPADDEDBORDER, dpi);
            int frameY = GetMetricForDpi(SM_CYSIZEFRAME, dpi) + GetMetricForDpi(SM_CXPADDEDBORDER, dpi);
            ncc.rgrc0.Left += frameX;
            ncc.rgrc0.Right -= frameX;
            ncc.rgrc0.Bottom -= frameY;
            if (IsZoomed(Handle)) {
                ncc.rgrc0.Top += frameY;
            }
            Marshal.StructureToPtr(ncc, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }

        if (m.Msg == WM_NCHITTEST) {
            base.WndProc(ref m);
            int defHit = m.Result.ToInt32();
            if (defHit >= WindowChromeHitTest.HTLEFT && defHit <= WindowChromeHitTest.HTBOTTOMRIGHT) return;
            var screenPoint = WindowChromeHitTest.UnpackScreenPoint(m.LParam);
            var clientPoint = PointToClient(screenPoint);
            int grip = Math.Max(6, (int)Math.Round(6.0 * GetWindowDpi() / 96.0));
            int hit = WindowChromeHitTest.HitTest(clientPoint, ClientSize, IsZoomed(Handle), grip, chromeRects);
            m.Result = (IntPtr)hit;
            return;
        }

        if (m.Msg == WM_NCMOUSEMOVE) {
            if (m.WParam.ToInt64() == WindowChromeHitTest.HTMAXBUTTON) {
                TrackNonClientMouseLeave();
                SetMaxButtonHover(true);
            } else {
                SetMaxButtonHover(false);
            }
            base.WndProc(ref m);
            return;
        }

        if (m.Msg == WM_NCMOUSELEAVE) {
            maxButtonPressed = false;
            SetMaxButtonHover(false);
            base.WndProc(ref m);
            return;
        }

        if (m.Msg == WM_NCLBUTTONDOWN && m.WParam.ToInt64() == WindowChromeHitTest.HTMAXBUTTON) {
            maxButtonPressed = true;
            m.Result = IntPtr.Zero;
            return;
        }

        if (m.Msg == WM_NCLBUTTONUP) {
            bool wasMax = maxButtonPressed;
            maxButtonPressed = false;
            if (m.WParam.ToInt64() == WindowChromeHitTest.HTMAXBUTTON) {
                if (wasMax) ToggleMaximize();
                m.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref m);
            return;
        }

        if (m.Msg == WM_ACTIVATE) {
            ApplyDwmFrame();
            base.WndProc(ref m);
            return;
        }

        if (m.Msg == WM_DPICHANGED) {
            var suggested = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
            SetWindowPos(Handle, IntPtr.Zero, suggested.Left, suggested.Top,
                suggested.Right - suggested.Left, suggested.Bottom - suggested.Top,
                0x0004 | 0x0010); // SWP_NOZORDER | SWP_NOACTIVATE
            PostWindowState();
            m.Result = IntPtr.Zero;
            return;
        }

        base.WndProc(ref m);
    }

    bool SameOrigin(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.GetLeftPart(UriPartial.Authority) == origin.GetLeftPart(UriPartial.Authority);
    }

    static bool IsApiUri(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.AbsolutePath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase);
    }

    static string TextValue(Dictionary<string, object> value, string key)
    {
        object entry;
        return value != null && value.TryGetValue(key, out entry) ? entry as string : null;
    }

    static string SlotKey(Dictionary<string, object> data)
    {
        var pane = TextValue(data, "pane");
        var account = TextValue(data, "account");
        return pane != null && account != null && Regex.IsMatch(pane, @"^[\w-]{1,80}$") &&
            Regex.IsMatch(account, @"^[\w-]{1,100}$") ? account : null;
    }

    async Task HandleWorkbenchMessage(Dictionary<string, object> message)
    {
        if (closingForm) return;
        var action = TextValue(message, "action");
        if (TextValue(message, "type") == "dialog.pickFolder") {
            using (var dialog = new FolderBrowserDialog()) {
                dialog.Description = TextValue(message, "description") ?? "Choose a folder";
                var paths = dialog.ShowDialog(this) == DialogResult.OK ? new[] { dialog.SelectedPath } : new string[0];
                workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { id = TextValue(message, "id"), paths }));
            }
        } else if (TextValue(message, "type") == "dialog.pickFiles") {
            using (var dialog = new OpenFileDialog()) {
                dialog.Multiselect = true;
                var paths = dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : new string[0];
                workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { id = TextValue(message, "id"), paths }));
            }
        } else if (action == "update.apply") {
            try {
                if (viewerOnly) throw new InvalidOperationException("Updates require the desktop host.");
                string pending = UpdateApply.PendingPath();
                string app = AppDomain.CurrentDomain.BaseDirectory;
                UpdateApply.ValidatePending(pending, app);
                UpdateApply.StartHelper(pending, Process.GetCurrentProcess().Id, app, false);
                Close();
            } catch (Exception error) { Report(false, "Could not start the update: " + error.Message); }
        } else if (action == "window.minimize") {
            PostMessage(Handle, 0x0112, (IntPtr)0xF020, IntPtr.Zero); // WM_SYSCOMMAND SC_MINIMIZE
        } else if (action == "window.maximize") {
            ToggleMaximize();
        } else if (action == "window.close") {
            Close();
        } else if (action == "window.icon") {
            var png = TextValue(message, "png");
            if (!String.IsNullOrEmpty(png) && png.Length <= 262144) {
                ApplyDynamicIcon(png, TextValue(message, "theme"), TextValue(message, "chroma"), TextValue(message, "well"));
            }
        } else if (action == "window.chromeRects") {
            UpdateChromeRects(message);
        } else if (action == "window.drag") {
            ReleaseCapture();
            SendMessage(Handle, 0x00A1, (IntPtr)2, IntPtr.Zero);
        } else if (action == "chat.layout") {
            slots.Clear();
            object dragging;
            draggingDivider = message.TryGetValue("dragging", out dragging) && Boolean.Equals(dragging, true);
            object overlay;
            updatePill = Rectangle.Empty;
            if (message.TryGetValue("updatePill", out overlay)) TryBounds(overlay as Dictionary<string, object>, out updatePill);
            menus.Clear();
            object shownMenus;
            if (message.TryGetValue("menus", out shownMenus) && shownMenus is object[]) {
                foreach (var item in (object[])shownMenus) {
                    Rectangle menu;
                    if (TryBounds(item as Dictionary<string, object>, out menu)) menus.Add(menu);
                }
            }
            object list;
            if (message.TryGetValue("slots", out list) && list is object[]) {
                foreach (var item in (object[])list) {
                    var slot = item as Dictionary<string, object>;
                    var key = SlotKey(slot);
                    Rectangle bounds;
                    if (key != null && TryBounds(slot, out bounds)) slots[key] = bounds;
                }
            }
            UpdateDockedWindows();
        } else if (action == "core.openUpdates") {
            Process.Start(new ProcessStartInfo {
                FileName = "https://github.com/herdrdev/herdr-core/releases/latest", UseShellExecute = true
            });
        } else if (action == "explorer.open") {
            var fullPath = TextValue(message, "fullPath");
            var select = message.ContainsKey("select") && Boolean.Equals(message["select"], true);
            if (!String.IsNullOrEmpty(fullPath) && IsAllowedExplorerPath(workspace, fullPath)) {
                var canonical = Path.GetFullPath(fullPath);
                var isFile = File.Exists(canonical);
                var isDir = Directory.Exists(canonical);
                if (isFile || isDir) {
                    AllowSetForegroundWindow(-1);
                    var safePath = canonical.Replace("\"", "");
                    var useSelect = select || isFile;
                    Process.Start(new ProcessStartInfo {
                        FileName = "explorer.exe",
                        Arguments = useSelect ? "/select,\"" + safePath + "\"" : "\"" + safePath + "\"",
                        UseShellExecute = true,
                    });
                }
            }
        } else if (action == "notify.toast") {
            var title = TextValue(message, "title");
            var body = TextValue(message, "body");
            var level = TextValue(message, "level");
            var force = message.ContainsKey("force") && Boolean.Equals(message["force"], true);
            if (!String.IsNullOrEmpty(title) && (force || Form.ActiveForm == null || WindowState == FormWindowState.Minimized)) {
                ShowToast(title.Length > 64 ? title.Substring(0, 64) : title,
                    String.IsNullOrEmpty(body) ? title : (body.Length > 200 ? body.Substring(0, 200) : body),
                    String.Equals(level, "warning", StringComparison.OrdinalIgnoreCase) ? ToolTipIcon.Warning : ToolTipIcon.Info);
            }
        } else if (action == "chat.skinInstructions") {
            var path = Path.Combine(workspace, "browser-skin");
            Clipboard.SetText(path);
            MessageBox.Show(this, "Turn on Developer mode, choose Load unpacked, then select this folder:\r\n\r\n" + path,
                "Skin: install once", MessageBoxButtons.OK, MessageBoxIcon.Information);
        } else if (action == "chat.browserChanged") {
            pendingChats.Clear();
            foreach (var chat in chats.Values) CloseChat(chat);
            chats.Clear();
        } else if (action == "chat.closeAccount") {
            var key = TextValue(message, "account");
            if (String.IsNullOrEmpty(key)) return;
            pendingChats.Remove(key);
            DockedChat chat;
            if (chats.TryGetValue(key, out chat)) {
                chats.Remove(key);
                CloseChat(chat);
            }
            if (message.ContainsKey("release"))
                workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "chat.released", account = key }));
        } else if (action == "chat.open") {
            var key = SlotKey(message);
            if (key == null) return;
            if (chats.ContainsKey(key) && IsWindow(chats[key].Window)) {
                UpdateDockedWindows();
                Report(true, "Live chat ready.", TextValue(message, "pane"), TextValue(message, "account"), chats[key].SkinPath);
                return;
            }
            if (pendingChats.ContainsKey(key)) return;
            if (chats.ContainsKey(key)) { chats[key].Panel.Dispose(); chats.Remove(key); }
            var attempt = new object();
            pendingChats[key] = attempt;
            var stage = "launch";
            var trace = new ChatOpenTrace();
            Func<bool> isCurrent = () => !closingForm && pendingChats.ContainsKey(key) && pendingChats[key] == attempt;
            try {
                var chat = await OpenChat(key, next => {
                    LogChatDock(key, stage, true);
                    stage = next;
                }, isCurrent, trace);
                if (chat == null) return;
                object current;
                if (closingForm || !pendingChats.TryGetValue(key, out current) || current != attempt) {
                    CloseChat(chat);
                    LogChatDock(key, stage, true);
                    return;
                }
                chats[key] = chat;
                UpdateDockedWindows();
                LogChatDock(key, stage, true, chat.Browser);
                Report(true, "Live chat ready.", TextValue(message, "pane"), TextValue(message, "account"), chat.SkinPath, browser: chat.Browser);
            } catch (Exception error) {
                var detail = DescribeChatOpenError(error, stage);
                if (String.IsNullOrEmpty(trace.Decision)) trace.Decision = "failed at " + stage + ": " + detail;
                LogChatDock(key, stage, false, detail);
                var logPath = WriteChatOpenLog(key, stage, error, detail, trace);
                object current;
                if (pendingChats.TryGetValue(key, out current) && current == attempt) {
                    DockedChat chat;
                    if (chats.TryGetValue(key, out chat)) {
                        chats.Remove(key);
                        CloseChat(chat);
                    }
                    Report(false, "Could not open this chat", TextValue(message, "pane"), key, stage: stage, detail: detail, logPath: logPath);
                }
            } finally {
                object current;
                if (pendingChats.TryGetValue(key, out current) && current == attempt) pendingChats.Remove(key);
            }
        }
    }

    void LogChatDock(string account, string stage, bool ok, string detail = null)
    {
        var directory = Path.Combine(workspace, ".jackalope");
        var path = Path.Combine(directory, "chat-dock.log");
        try {
            Directory.CreateDirectory(directory);
            var lines = File.Exists(path) ? File.ReadAllLines(path) : new string[0];
            var keep = Math.Min(lines.Length, 199);
            var updated = new string[keep + 1];
            Array.Copy(lines, lines.Length - keep, updated, 0, keep);
            var suffix = String.IsNullOrWhiteSpace(detail) ? "" : " " + Regex.Replace(detail, @"[\r\n]+", " ").Trim();
            updated[keep] = DateTime.UtcNow.ToString("o") + " " + account + " " + stage + " " + (ok ? "ok" : "fail") + suffix;
            File.WriteAllLines(path, updated);
        } catch (IOException) { }
          catch (UnauthorizedAccessException) { }
    }

    static string DescribeChatOpenError(Exception error, string stage)
    {
        var message = error != null ? error.Message : null;
        if (!String.IsNullOrWhiteSpace(message)) return Regex.Replace(message, @"[\r\n]+", " ").Trim();
        if (stage == "discovery") return "The browser started, but its chat window did not appear in time.";
        if (stage == "dock") return "Windows could not dock the browser window into the chat pane.";
        return "The chat browser could not be started.";
    }

    string WriteChatOpenLog(string account, string stage, Exception error, string detail, ChatOpenTrace trace)
    {
        try {
            var logsDir = Path.Combine(userDataDir, "logs");
            Directory.CreateDirectory(logsDir);
            var timestamp = DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff");
            var logPath = Path.Combine(logsDir, "chat-open-" + timestamp + ".log");
            var lines = new List<string> {
                "timestamp=" + DateTime.UtcNow.ToString("o"),
                "account=" + (account ?? ""),
                "stage=" + (stage ?? ""),
                "detail=" + (detail ?? ""),
                "browser=" + (trace != null ? trace.Browser ?? "" : ""),
                "executable=" + (trace != null ? trace.Executable ?? "" : ""),
                "args=" + (trace != null ? trace.Args ?? "" : ""),
                "url=" + (trace != null ? trace.Url ?? "" : ""),
                "launched_pid=" + (trace != null ? trace.LaunchedPid.ToString() : "0"),
                "elapsed_ms=" + (trace != null ? trace.ElapsedMs.ToString() : "0"),
                "decision=" + (trace != null ? trace.Decision ?? "" : ""),
                "exception=" + (error != null ? error.GetType().FullName : ""),
                "message=" + (error != null ? error.Message : ""),
            };
            if (error != null && error.InnerException != null) {
                lines.Add("inner_exception=" + error.InnerException.GetType().FullName);
                lines.Add("inner_message=" + error.InnerException.Message);
            }
            if (trace != null && trace.Progress.Count > 0) {
                lines.Add("progress_count=" + trace.Progress.Count);
                foreach (var entry in trace.Progress) lines.Add("progress=" + entry);
            }
            if (trace != null && trace.Candidates.Count > 0) {
                lines.Add("candidates_seen=" + trace.Candidates.Count);
                foreach (var candidate in trace.Candidates) lines.Add("candidate=" + candidate);
            } else {
                lines.Add("candidates_seen=0");
            }
            File.WriteAllLines(logPath, lines);
            return logPath;
        } catch {
            return null;
        }
    }

    void UpdateChromeRects(Dictionary<string, object> message)
    {
        var next = new ChromeRects();
        object rawTitle;
        Rectangle rect;
        if (message.TryGetValue("titleBar", out rawTitle) && TryRawRect(rawTitle as Dictionary<string, object>, out rect))
            next.TitleBar = rect;
        object rawMax;
        if (message.TryGetValue("maxButton", out rawMax) && TryRawRect(rawMax as Dictionary<string, object>, out rect))
            next.MaxButton = rect;
        object rawNoDrag;
        var list = new List<Rectangle>();
        if (message.TryGetValue("noDrag", out rawNoDrag) && rawNoDrag is object[]) {
            foreach (var item in (object[])rawNoDrag) {
                if (TryRawRect(item as Dictionary<string, object>, out rect)) list.Add(rect);
            }
        }
        next.NoDrag = list.ToArray();
        chromeRects = next;
    }

    static bool TryRawRect(Dictionary<string, object> data, out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        if (data == null) return false;
        try {
            var left = Convert.ToInt32(data["left"]);
            var top = Convert.ToInt32(data["top"]);
            var right = Convert.ToInt32(data["right"]);
            var bottom = Convert.ToInt32(data["bottom"]);
            if (right <= left || bottom <= top) return false;
            bounds = Rectangle.FromLTRB(left, top, right, bottom);
            return true;
        } catch { return false; }
    }

    bool TryBounds(Dictionary<string, object> slot, out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        try {
            var left = Convert.ToInt32(slot["left"]);
            var top = Convert.ToInt32(slot["top"]);
            var right = Convert.ToInt32(slot["right"]);
            var bottom = Convert.ToInt32(slot["bottom"]);
            bounds = Rectangle.Intersect(ClientRectangle, Rectangle.FromLTRB(left, top, right, bottom));
            return bounds.Width > 0 && bounds.Height > 0;
        } catch { return false; }
    }

    // A chat page lays itself out again at every new size, so during a drag it is only cropped.
    bool draggingDivider, inMoveSize, sizingWindow;

    // The web view rebuilds the title bar's drag region at every new size, which stalls the window.
    // The page drops that region while an edge is being dragged and restores it on release.
    void SetSizing(bool sizing)
    {
        sizingWindow = sizing;
        if (workbench.CoreWebView2 != null)
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "window.sizing", sizing }));
    }

    void UpdateDockedWindows()
    {
        var hold = draggingDivider || sizingWindow;
        foreach (var item in chats) {
            Rectangle bounds;
            if (!slots.TryGetValue(item.Key, out bounds)) {
                if (item.Value.Panel.Visible) ++item.Value.RepaintGeneration;
                item.Value.Panel.Hide();
                continue;
            }
            var chat = item.Value;
            bool wasVisible = chat.Panel.Visible;
            var previousBounds = chat.Panel.Bounds;
            // What lies over this chat: the update notice and any open menu, relative to the chat.
            var covered = new List<Rectangle>();
            foreach (var over in new List<Rectangle>(menus) { updatePill }) {
                var part = Rectangle.Intersect(over, bounds);
                if (part.IsEmpty) continue;
                part.Offset(-bounds.X, -bounds.Y);
                covered.Add(part);
            }
            var clip = String.Join(";", covered);
            // Every layout message used to move, restack and repaint every chat, which flashed and lagged.
            if (wasVisible && previousBounds == bounds && chat.Clip == clip && (hold || chat.DockedSize == bounds.Size)) continue;
            chat.Panel.Bounds = bounds;
            var previousRegion = chat.Panel.Region;
            if (covered.Count > 0) {
                var region = new Region(new Rectangle(Point.Empty, bounds.Size));
                foreach (var part in covered) region.Exclude(part);
                chat.Panel.Region = region;
            } else if (previousRegion != null) chat.Panel.Region = null;
            if (previousRegion != null) previousRegion.Dispose();
            chat.Clip = clip;
            if (hold && wasVisible) { ++chat.RepaintGeneration; continue; }
            if (chat.DockedSize != bounds.Size) {
                chat.DockedSize = bounds.Size;
                MoveDockedWindow(chat.Window, bounds.Width, bounds.Height);
            }
            if (!wasVisible) {
                chat.Panel.Show();
                chat.Panel.BringToFront();
            }
            RefreshDockedWindow(chat, !wasVisible);
        }
    }

    // Runs once, after the layout has stopped changing.
    async void RefreshDockedWindow(DockedChat chat, bool shown)
    {
        var window = chat.Window;
        var generation = ++chat.RepaintGeneration;
        chat.NeedsRepaint |= shown;
        await Task.Delay(250);
        if (generation != chat.RepaintGeneration || chat.Panel.IsDisposed || !IsWindow(window) || !chat.Panel.Visible) return;
        var size = chat.Panel.ClientSize;
        if (chat.NeedsRepaint) {
            // A window that has just been shown can stay blank until its size changes.
            chat.NeedsRepaint = false;
            SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame | AsyncWindowPos);
            MoveDockedWindow(window, size.Width + 1, size.Height);
        } else {
            // Tells the browser where it is on screen now, without laying the page out again.
            MoveDockedWindow(window, size.Width, size.Height, 1);
        }
        MoveDockedWindow(window, size.Width, size.Height);
    }

    // Asynchronous, so a busy browser never stalls the app's own window.
    static void MoveDockedWindow(IntPtr window, int width, int height, int offset = 0)
    {
        var pad = Math.Max(0, GetSystemMetrics(32) + GetSystemMetrics(92));
        SetWindowPos(window, IntPtr.Zero, offset - pad, 0, width + pad * 2, height + pad,
            0x0004 | 0x0010 | AsyncWindowPos); // SWP_NOZORDER | SWP_NOACTIVATE
    }

    // Nothing is drawn while minimized. Terminals, timers and network traffic carry on.
    void SetDrawing(bool drawing)
    {
        if (workbench.Visible == drawing) return;
        var hadFocus = ActiveControl == workbench;
        workbench.Visible = drawing;
        foreach (var chat in chats.Values) {
            if (IsWindow(chat.Window)) ShowWindowAsync(chat.Window, drawing ? 8 : 0); // SW_SHOWNA, SW_HIDE
        }
        if (drawing && hadFocus) workbench.Focus();
    }

    static WebClient CreateApiClient(Uri apiOrigin)
    {
        var client = new WebClient { Encoding = Encoding.UTF8 };
        client.Headers[HttpRequestHeader.ContentType] = "application/json";
        client.Headers["Origin"] = apiOrigin.GetLeftPart(UriPartial.Authority);
        var token = Environment.GetEnvironmentVariable("JACKALOPE_API_TOKEN");
        if (!String.IsNullOrEmpty(token)) client.Headers["X-Jackalope-Token"] = token;
        return client;
    }

    async Task<DockedChat> OpenChat(string id, Action<string> startStage, Func<bool> isCurrent, ChatOpenTrace trace)
    {
        var existing = new HashSet<IntPtr>(TopLevelWindows(false));
        Dictionary<string, object> launch;
        using (var client = CreateApiClient(origin)) {
            try {
                var reply = await client.UploadStringTaskAsync(new Uri(origin, "api/mux-chat"),
                    json.Serialize(new { action = "open", account = id, compact = true, dock = true }));
                launch = json.Deserialize<Dictionary<string, object>>(reply);
            } catch (WebException error) {
                if (error.Response == null) throw;
                using (var response = error.Response)
                using (var reader = new StreamReader(response.GetResponseStream())) {
                    var body = reader.ReadToEnd();
                    string serverError = null;
                    try {
                        var reply = json.Deserialize<Dictionary<string, object>>(body);
                        serverError = TextValue(reply, "error");
                    } catch {}
                    throw new InvalidOperationException(
                        !String.IsNullOrWhiteSpace(serverError) ? serverError : (!String.IsNullOrWhiteSpace(body) ? body : error.Message),
                        error);
                }
            }
        }
        var launchedPid = Convert.ToUInt32(launch["pid"]);
        var profile = TextValue(launch, "profileStore");
        var browser = TextValue(launch, "browser");
        var executable = TextValue(launch, "executable");
        var targetUrl = TextValue(launch, "url");
        var expectedExeName = !String.IsNullOrEmpty(executable) ? Path.GetFileName(executable) : null;
        var titleHints = BuildTitleHints(targetUrl);
        if (trace != null) {
            trace.Browser = browser;
            trace.Executable = executable;
            trace.Args = FormatLaunchArgs(launch);
            trace.Url = targetUrl;
            trace.ProfileStore = profile;
            trace.LaunchedPid = launchedPid;
        }
        // Without its own profile this can be the person's everyday browser, which must never be ended.
        var process = String.IsNullOrEmpty(profile) ? null : new ChatProcess((int)launchedPid);
        DockedChat chat = null;
        try {
            chat = await FindChatWindow(existing, launchedPid, profile, expectedExeName, titleHints, startStage, isCurrent, trace);
            if (chat == null) return null;
            chat.SkinPath = TextValue(launch, "skinPath");
            chat.Browser = browser;
            chat.Process = process;
            return chat;
        } finally {
            // Closed while opening, or never opened: nothing would show this browser again.
            if (chat == null && process != null) process.Kill();
        }
    }

    async Task<DockedChat> FindChatWindow(HashSet<IntPtr> existing, uint launchedPid, string profile, string expectedExeName,
        string[] titleHints, Action<string> startStage, Func<bool> isCurrent, ChatOpenTrace trace)
    {
        const int DiscoveryTimeoutMs = 30000;
        startStage("discovery");
        var elapsed = Stopwatch.StartNew();
        var nextProgressMs = 0L;
        var imageCache = new Dictionary<uint, string>();
        var profileCache = new Dictionary<uint, bool>();
        var loggedWindows = new HashSet<IntPtr>();
        IntPtr fallbackWindow = IntPtr.Zero;
        long fallbackFirstSeenMs = -1;
        while (isCurrent() && elapsed.ElapsedMilliseconds < DiscoveryTimeoutMs) {
            if (trace != null && elapsed.ElapsedMilliseconds >= nextProgressMs) {
                trace.Progress.Add(elapsed.ElapsedMilliseconds + "ms candidates=" + trace.Candidates.Count);
                nextProgressMs += 5000;
            }
            IntPtr bestWindow = IntPtr.Zero;
            int bestScore = -1;
            foreach (var candidate in TopLevelWindows(false)) {
                if (existing.Contains(candidate)) continue;
                var visible = IsWindowVisible(candidate);
                var iconic = IsIconic(candidate);
                if (!visible && !iconic) continue;
                uint pid;
                GetWindowThreadProcessId(candidate, out pid);
                if (pid == 0) continue;
                string procPath;
                if (!imageCache.TryGetValue(pid, out procPath)) {
                    procPath = GetProcessImagePath(pid);
                    imageCache[pid] = procPath;
                }
                var procName = !String.IsNullOrEmpty(procPath) ? Path.GetFileName(procPath) : "";
                var className = WindowClassName(candidate);
                var exeMatches = !String.IsNullOrEmpty(expectedExeName) && String.Equals(procName, expectedExeName, StringComparison.OrdinalIgnoreCase);
                var pidMatches = pid == launchedPid;
                if (!pidMatches && !exeMatches && className != "Chrome_WidgetWin_1") continue;
                bool profileMatches = false;
                if (!pidMatches && !String.IsNullOrEmpty(profile)) {
                    if (!profileCache.TryGetValue(pid, out profileMatches)) {
                        profileMatches = await Task.Run(() => MatchesProfile(pid, profile));
                        profileCache[pid] = profileMatches;
                    }
                }
                // A window of the same browser that belongs to another profile (the person's own browsing, say)
                // must never be docked. The executable name alone only counts when no profile was reported.
                var identified = pidMatches || profileMatches || (String.IsNullOrEmpty(profile) && exeMatches);
                if (!identified) continue;
                var title = WindowTitle(candidate);
                if (trace != null && loggedWindows.Add(candidate) && trace.Candidates.Count < 40) {
                    trace.Candidates.Add(
                        "hwnd=0x" + candidate.ToInt64().ToString("X") +
                        " pid=" + pid +
                        " proc=" + (String.IsNullOrEmpty(procName) ? "unknown" : procName) +
                        " cls=" + className +
                        " vis=" + visible +
                        " min=" + iconic +
                        " match=" + (pidMatches ? "pid" : (profileMatches ? "profile" : "exe")) +
                        " title=\"" + Regex.Replace(title, @"[\r\n""]+", " ").Trim() + "\"");
                }
                var titleMatched = MatchesTitleHint(title, titleHints);
                var hasTitle = !String.IsNullOrWhiteSpace(title);
                if (titleMatched) {
                    var score = 30 + (pidMatches || profileMatches ? 2 : 0) + (visible ? 1 : 0);
                    if (score > bestScore) { bestScore = score; bestWindow = candidate; }
                } else if (hasTitle) {
                    var score = 20 + (pidMatches || profileMatches ? 2 : 0) + (visible ? 1 : 0);
                    if (score > bestScore) { bestScore = score; bestWindow = candidate; }
                } else if ((pidMatches || profileMatches) && fallbackWindow == IntPtr.Zero) {
                    fallbackWindow = candidate;
                    fallbackFirstSeenMs = elapsed.ElapsedMilliseconds;
                }
            }
            if (bestWindow == IntPtr.Zero && fallbackWindow != IntPtr.Zero && IsWindow(fallbackWindow) &&
                elapsed.ElapsedMilliseconds - fallbackFirstSeenMs >= 2500) {
                bestWindow = fallbackWindow;
            }
            if (bestWindow != IntPtr.Zero) {
                if (!isCurrent()) return null;
                if (elapsed.ElapsedMilliseconds >= DiscoveryTimeoutMs) break;
                if (trace != null) {
                    trace.ElapsedMs = elapsed.ElapsedMilliseconds;
                    trace.Decision = "docking hwnd=0x" + bestWindow.ToInt64().ToString("X") + " title=\"" + WindowTitle(bestWindow) + "\"";
                }
                startStage("dock");
                if (IsIconic(bestWindow)) ShowWindow(bestWindow, 9); // SW_RESTORE
                return DockWindow(bestWindow);
            }
            var remaining = DiscoveryTimeoutMs - (int)elapsed.ElapsedMilliseconds;
            if (remaining > 0) await Task.Delay(Math.Min(100, remaining));
        }
        if (trace != null) {
            trace.ElapsedMs = elapsed.ElapsedMilliseconds;
            trace.Decision = "timeout after " + elapsed.ElapsedMilliseconds + "ms (candidates_seen=" + trace.Candidates.Count + ")";
        }
        if (!isCurrent()) return null;
        throw new InvalidOperationException("The browser did not provide a new window for this account.");
    }

    static string FormatLaunchArgs(Dictionary<string, object> launch)
    {
        object raw;
        if (launch == null || !launch.TryGetValue("args", out raw) || !(raw is object[])) return "";
        var parts = new List<string>();
        foreach (var item in (object[])raw) {
            var s = item as string;
            if (String.IsNullOrEmpty(s)) continue;
            if (s.IndexOf("token", StringComparison.OrdinalIgnoreCase) >= 0) continue;
            parts.Add(s);
        }
        return String.Join(" ", parts.ToArray());
    }

    static string[] BuildTitleHints(string url)
    {
        var hints = new List<string>();
        if (String.IsNullOrEmpty(url)) return hints.ToArray();
        if (url.IndexOf("about:blank", StringComparison.OrdinalIgnoreCase) >= 0) {
            hints.Add("about:blank");
            return hints.ToArray();
        }
        Uri uri;
        if (Uri.TryCreate(url, UriKind.Absolute, out uri) && !String.IsNullOrEmpty(uri.Host)) {
            hints.Add(uri.Host);
            var first = uri.Host.Split('.')[0];
            if (!String.IsNullOrEmpty(first) && first.Length >= 3 && !String.Equals(first, "www", StringComparison.OrdinalIgnoreCase)) {
                hints.Add(first);
            }
        }
        return hints.ToArray();
    }

    static bool MatchesTitleHint(string title, string[] hints)
    {
        if (String.IsNullOrWhiteSpace(title) || hints == null || hints.Length == 0) return false;
        foreach (var hint in hints) {
            if (title.IndexOf(hint, StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        return false;
    }

    static string WindowClassName(IntPtr window)
    {
        var name = new StringBuilder(64);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    static string WindowTitle(IntPtr window)
    {
        var title = new StringBuilder(256);
        GetWindowText(window, title, title.Capacity);
        return title.ToString();
    }

    static string GetProcessImagePath(uint pid)
    {
        var handle = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (handle == IntPtr.Zero) return null;
        try {
            var buffer = new StringBuilder(1024);
            int size = buffer.Capacity;
            return QueryFullProcessImageName(handle, 0, buffer, ref size) ? buffer.ToString(0, size) : null;
        } finally {
            CloseHandle(handle);
        }
    }

    static List<IntPtr> TopLevelWindows(bool visibleOnly)
    {
        var windows = new List<IntPtr>();
        EnumWindows((window, unused) => {
            if (visibleOnly && !IsWindowVisible(window)) return true;
            windows.Add(window);
            return true;
        }, IntPtr.Zero);
        return windows;
    }

    static bool MatchesProfile(uint pid, string profile)
    {
        using (var lookup = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId=" + pid))
        using (var rows = lookup.Get()) {
            foreach (ManagementObject row in rows) {
                var command = row["CommandLine"] as string ?? "";
                int count;
                var argv = CommandLineToArgvW(command, out count);
                if (argv == IntPtr.Zero) continue;
                try {
                    for (int i = 1; i < count; i++) {
                        var argument = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
                        if (String.Equals(argument, "--user-data-dir=" + profile, StringComparison.OrdinalIgnoreCase)) return true;
                        if (i + 1 < count && String.Equals(argument, "--user-data-dir", StringComparison.OrdinalIgnoreCase) &&
                            String.Equals(Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, (i + 1) * IntPtr.Size)), profile, StringComparison.OrdinalIgnoreCase)) return true;
                    }
                } finally { LocalFree(argv); }
            }
        }
        return false;
    }

    DockedChat DockWindow(IntPtr window)
    {
        var panel = new BrowserPanel { Visible = false, BrowserWindow = window, BackColor = ColorTranslator.FromHtml("#111318") };
        Controls.Add(panel);
        var original = GetWindowLong(window, WindowStyle);
        SetWindowLong(window, WindowStyle, (original | ChildStyle) & ~BorderAndPopupStyles);
        SetParent(window, panel.Handle);
        if (GetParent(window) != panel.Handle) {
            SetWindowLong(window, WindowStyle, original);
            panel.Dispose();
            throw new InvalidOperationException("Windows could not dock the browser window.");
        }
        SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame);
        return new DockedChat { Panel = panel, Window = window, OriginalStyle = original };
    }

    // A link opened from a chat gets its own window in that chat's browser, which was started off screen:
    // it arrives minimized or out of sight. Bring each such window to the person, once.
    static void SurfaceLinkWindows(HashSet<uint> chatProcesses, HashSet<IntPtr> handled)
    {
        foreach (var window in BrowserWindows(true)) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            // Only full browser windows: menus and tooltips have no sizing frame or title.
            if (!chatProcesses.Contains(pid) || handled.Contains(window) ||
                (GetWindowLong(window, WindowStyle) & 0x00040000) == 0 || WindowTitle(window).Length == 0) continue;
            handled.Add(window);
            ShowWindow(window, 9); // SW_RESTORE
            var area = Screen.PrimaryScreen.WorkingArea;
            RECT rect;
            if (GetWindowRect(window, out rect) &&
                !OnAnyScreen(Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom)))
                SetWindowPos(window, IntPtr.Zero, area.X + area.Width / 10, area.Y + area.Height / 10,
                    area.Width * 4 / 5, area.Height * 4 / 5, 0x0004); // SWP_NOZORDER
            SetForegroundWindow(window);
        }
    }

    static bool OnAnyScreen(Rectangle bounds)
    {
        foreach (var screen in Screen.AllScreens) if (screen.WorkingArea.IntersectsWith(bounds)) return true;
        return false;
    }

    void WatchLinkWindows()
    {
        var timer = new System.Windows.Forms.Timer { Interval = 500 };
        var handled = new HashSet<IntPtr>();
        timer.Tick += (sender, args) => {
            var processes = new HashSet<uint>();
            foreach (var chat in chats.Values) {
                uint pid;
                handled.Add(chat.Window);
                if (IsWindow(chat.Window) && GetWindowThreadProcessId(chat.Window, out pid) != 0) processes.Add(pid);
            }
            if (processes.Count > 0) SurfaceLinkWindows(processes, handled);
        };
        FormClosed += (sender, args) => timer.Dispose();
        timer.Start();
    }

    static void CloseChat(DockedChat chat)
    {
        if (IsWindow(chat.Window)) {
            SetParent(chat.Window, IntPtr.Zero);
            SetWindowLong(chat.Window, WindowStyle, chat.OriginalStyle);
            SetWindowPos(chat.Window, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame);
            PostMessage(chat.Window, 0x0010, IntPtr.Zero, IntPtr.Zero);
        }
        chat.Panel.Dispose();
        if (chat.Process != null) chat.Process.KillWhenDone(HasVisibleWindow);
    }

    static bool HasVisibleWindow(int process)
    {
        foreach (var window in BrowserWindows(true)) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid == process && WindowTitle(window).Length > 0) return true;
        }
        return false;
    }

    static List<IntPtr> BrowserWindows(bool visibleOnly)
    {
        var windows = new List<IntPtr>();
        EnumWindows((window, unused) => {
            if (visibleOnly && !IsWindowVisible(window)) return true;
            var name = new StringBuilder(64);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() == "Chrome_WidgetWin_1") windows.Add(window);
            return true;
        }, IntPtr.Zero);
        return windows;
    }

    void Report(bool ok, string message, string pane = null, string account = null, string skinPath = null, string stage = null, string detail = null, string logPath = null, string browser = null)
    {
        if (!IsDisposed && workbench.CoreWebView2 != null)
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "chat.status", ok, message, pane, account, skinPath, stage, detail, logPath, browser }));
    }

    void ShowToast(string title, string body, ToolTipIcon icon)
    {
        if (trayIcon == null) {
            trayIcon = new NotifyIcon {
                Icon = Icon ?? SystemIcons.Application,
                Text = "J.A.C.K.A.L.O.P.E.",
                Visible = true,
            };
            trayIcon.BalloonTipClicked += (s, e) => {
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
            };
        }
        trayIcon.ShowBalloonTip(5000, title, body, icon);
    }

    static bool IsAllowedExplorerPath(string workspaceRoot, string candidate)
    {
        string target;
        try { target = Path.GetFullPath(candidate).TrimEnd('\\', '/'); } catch { return false; }
        var roots = new List<string> { workspaceRoot };
        try {
            var layoutPath = Path.Combine(workspaceRoot, ".jackalope", "layout.json");
            if (File.Exists(layoutPath)) {
                var parsed = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(layoutPath)) as Dictionary<string, object>;
                var ranges = parsed != null && parsed.ContainsKey("ranges") ? parsed["ranges"] as object[] : null;
                if (ranges != null) {
                    foreach (var item in ranges) {
                        var r = TextValue(item as Dictionary<string, object>, "root");
                        if (!String.IsNullOrEmpty(r)) roots.Add(r);
                    }
                }
            }
        } catch {}
        foreach (var rawRoot in roots) {
            try {
                var rootPath = Path.GetFullPath(rawRoot).TrimEnd('\\', '/');
                if (String.Equals(target, rootPath, StringComparison.OrdinalIgnoreCase) ||
                    target.StartsWith(rootPath + "\\", StringComparison.OrdinalIgnoreCase)) return true;
            } catch {}
        }
        return false;
    }

    static string Quote(string value)
    {
        if (String.IsNullOrEmpty(value)) return "\"\"";
        var sb = new System.Text.StringBuilder("\"");
        int backslashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') {
                backslashes++;
            } else if (ch == '"') {
                sb.Append('\\', backslashes * 2 + 1).Append('"');
                backslashes = 0;
            } else {
                if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
                sb.Append(ch);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        return sb.Append('"').ToString();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct NCCALCSIZE_PARAMS { public RECT rgrc0, rgrc1, rgrc2; public IntPtr lppos; }

    [StructLayout(LayoutKind.Sequential)]
    struct MARGINS { public int Left, Right, Top, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct TRACKMOUSEEVENT { public uint cbSize, dwFlags; public IntPtr hwndTrack; public uint dwHoverTime; }

    delegate bool EnumCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback callback, IntPtr parameter);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int limit);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int limit);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr window, IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] static extern bool RedrawWindow(IntPtr window, IntPtr updateRect, IntPtr updateRegion, uint flags);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT lpEventTrack);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr window, ref MARGINS margins);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attr, ref int attrValue, int attrSize);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] static extern IntPtr SetClassLongPtr(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("shell32.dll")] static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
}
