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
    const uint RefreshFrame = 0x0020 | 0x0010 | 0x0004 | 0x0002 | 0x0001;
    readonly Uri origin;
    readonly string workspace;
    readonly WebView2 workbench = new WebView2 { Dock = DockStyle.Fill };
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Dictionary<string, DockedChat> chats = new Dictionary<string, DockedChat>();
    readonly Dictionary<string, Rectangle> slots = new Dictionary<string, Rectangle>();
    readonly Dictionary<string, object> pendingChats = new Dictionary<string, object>();
    bool closingForm;
    bool shutdownFinished;
    Rectangle updatePill;
    NotifyIcon trayIcon;
    IntPtr dynamicIconHandle;
    Icon dynamicIcon;

    sealed class DockedChat
    {
        public Panel Panel;
        public IntPtr Window;
        public string SkinPath;
        public int OriginalStyle;
        public int RepaintGeneration;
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

    [STAThread] static void Main(string[] args)
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        if (args.Length == 2) {
            Uri directOrigin;
            if (!Uri.TryCreate(args[0], UriKind.Absolute, out directOrigin) ||
                directOrigin.Scheme != "http" || directOrigin.Host != "127.0.0.1" || directOrigin.AbsolutePath != "/") return;
            Application.Run(new WorkbenchHost(directOrigin, Path.GetFullPath(args[1])));
            return;
        }

        if (args.Length > 1) return;

        var projectRoot = FindProjectRoot(AppDomain.CurrentDomain.BaseDirectory);
        if (projectRoot == null) {
            MessageBox.Show("Could not locate src\\server.mjs from " + AppDomain.CurrentDomain.BaseDirectory, "J.A.C.K.A.L.O.P.E.");
            return;
        }
        var workspaceRoot = args.Length == 1 && Directory.Exists(args[0]) ? Path.GetFullPath(args[0]) : projectRoot;
        var port = FindFreeLoopbackPort();
        var origin = new Uri("http://127.0.0.1:" + port + "/");

        if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("JACKALOPE_API_TOKEN"))) {
            var bytes = new byte[32];
            using (var rng = new RNGCryptoServiceProvider()) rng.GetBytes(bytes);
            var sb = new StringBuilder(64);
            foreach (var b in bytes) sb.Append(b.ToString("x2"));
            Environment.SetEnvironmentVariable("JACKALOPE_API_TOKEN", sb.ToString());
        }

        Process server = null;
        try {
            server = StartHiddenNodeServer(projectRoot, port);
            if (!WaitForServerReady(origin, server, 8000)) {
                MessageBox.Show("J.A.C.K.A.L.O.P.E. server failed to start. Check that Node.js >= 24 is installed on PATH.", "J.A.C.K.A.L.O.P.E.");
                return;
            }
            Application.Run(new WorkbenchHost(origin, workspaceRoot));
        } catch (Exception error) {
            MessageBox.Show(error.Message, "J.A.C.K.A.L.O.P.E.");
        } finally {
            if (server != null) {
                try {
                    if (!server.HasExited && !server.WaitForExit(1500)) server.Kill();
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

    static Process StartHiddenNodeServer(string projectRoot, int port)
    {
        var script = "import { startWorkspace } from './src/server.mjs'; await startWorkspace({ port: " + port + " });";
        var info = new ProcessStartInfo {
            FileName = "node.exe",
            Arguments = "--input-type=module -e " + Quote(script),
            WorkingDirectory = projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        var proc = Process.Start(info);
        if (proc != null) {
            try { proc.StandardInput.Close(); } catch {}
            proc.OutputDataReceived += (s, e) => {};
            proc.ErrorDataReceived += (s, e) => {};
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

    WorkbenchHost(Uri origin, string workspace)
    {
        this.origin = origin;
        this.workspace = workspace;
        Text = "J.A.C.K.A.L.O.P.E.";
        ShowInTaskbar = true;
        try {
            var savedIco = Path.Combine(workspace, ".jackalope", "app-theme.ico");
            Icon = File.Exists(savedIco) ? new Icon(savedIco) : Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        } catch {}
        BackColor = Color.FromArgb(10, 14, 12);
        FormBorderStyle = FormBorderStyle.None;
        var currentScreen = Screen.FromPoint(Cursor.Position);
        var screen = currentScreen.WorkingArea;
        var width = Math.Min(1280, screen.Width);
        var height = Math.Min(800, screen.Height);
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(screen.Left + (screen.Width - width) / 2,
            screen.Top + (screen.Height - height) / 2, width, height);
        UpdateMaximizedBounds(currentScreen);
        WindowState = FormWindowState.Maximized;
        Padding = Padding.Empty;
        ResizeEnd += (sender, args) => FitToScreen();
        SizeChanged += (sender, args) => {
            Padding = WindowState == FormWindowState.Maximized ? Padding.Empty : new Padding(3);
            PostWindowState();
        };
        workbench.DefaultBackgroundColor = Color.FromArgb(10, 14, 12);
        Controls.Add(workbench);
        Shown += async (sender, args) => {
            try {
                var environment = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(
                    userDataFolder: Path.Combine(workspace, ".jackalope", "desktop-workbench"));
                await workbench.EnsureCoreWebView2Async(environment);
                workbench.CoreWebView2.NavigationStarting += (view, navigation) => {
                    if (!SameOrigin(navigation.Uri) || IsApiUri(navigation.Uri)) navigation.Cancel = true;
                };
                workbench.CoreWebView2.NavigationCompleted += (view, nav) => PostWindowState();
                workbench.CoreWebView2.NewWindowRequested += (view, request) => {
                    request.Handled = true;
                    if (SameOrigin(request.Uri) && !IsApiUri(request.Uri)) Process.Start(new ProcessStartInfo {
                        FileName = Application.ExecutablePath,
                        Arguments = Quote(request.Uri) + " " + Quote(workspace),
                        UseShellExecute = false,
                    });
                };
                workbench.CoreWebView2.WebMessageReceived += async (view, message) => {
                    if (!SameOrigin(message.Source)) return;
                    try { await HandleWorkbenchMessage(json.DeserializeObject(message.WebMessageAsJson) as Dictionary<string, object>); }
                    catch (Exception error) { Report(false, error.Message); }
                };
                var sessionToken = Environment.GetEnvironmentVariable("JACKALOPE_API_TOKEN");
                if (!String.IsNullOrEmpty(sessionToken)) {
                    var cookie = workbench.CoreWebView2.CookieManager.CreateCookie("jackalope_session", sessionToken, origin.Host, "/");
                    cookie.IsHttpOnly = true;
                    workbench.CoreWebView2.CookieManager.AddOrUpdateCookie(cookie);
                }
                workbench.CoreWebView2.Navigate(origin.AbsoluteUri);
            } catch (Exception error) {
                MessageBox.Show(error.Message, "JACKALOPE");
                Close();
            }
        };
        FormClosing += async (sender, args) => {
            if (shutdownFinished) return;
            args.Cancel = true;
            if (closingForm) return;
            closingForm = true;
            try { await RequestShutdown(); }
            finally { shutdownFinished = true; Close(); }
        };
        FormClosed += (sender, args) => {
            if (trayIcon != null) { trayIcon.Visible = false; trayIcon.Dispose(); trayIcon = null; }
            if (dynamicIcon != null) { dynamicIcon.Dispose(); dynamicIcon = null; }
            if (dynamicIconHandle != IntPtr.Zero) { DestroyIcon(dynamicIconHandle); dynamicIconHandle = IntPtr.Zero; }
            foreach (var chat in chats.Values) CloseChat(chat);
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
        var deadline = Task.Delay(8000);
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

    void ApplyDynamicIcon(string base64Png)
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
            SetClassLongPtr(Handle, -14, nextIcon.Handle);
            SetClassLongPtr(Handle, -34, nextIcon.Handle);
            SendMessage(Handle, 0x0080, (IntPtr)1, nextIcon.Handle);
            SendMessage(Handle, 0x0080, (IntPtr)0, nextIcon.Handle);
            if (trayIcon != null) trayIcon.Icon = nextIcon;
            if (prevIcon != null) prevIcon.Dispose();

            var stateDir = Path.Combine(workspace, ".jackalope");
            Directory.CreateDirectory(stateDir);
            var icoPath = Path.Combine(stateDir, "app-theme.ico");
            File.WriteAllBytes(icoPath, icoBytes);
            var lnkPath = Path.Combine(workspace, "Open JACKALOPE Desktop.lnk");
            if (File.Exists(lnkPath)) {
                var shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType != null) {
                    dynamic shell = Activator.CreateInstance(shellType);
                    dynamic shortcut = shell.CreateShortcut(lnkPath);
                    if (!String.Equals((string)shortcut.IconLocation, icoPath + ",0", StringComparison.OrdinalIgnoreCase)) {
                        shortcut.IconLocation = icoPath + ",0";
                        shortcut.Save();
                        SHChangeNotify(0x08000000, 0x0000, IntPtr.Zero, IntPtr.Zero);
                    }
                }
            }
        } catch {}
    }

    void UpdateMaximizedBounds(Screen target)
    {
        var work = target.WorkingArea;
        var bounds = target.Bounds;
        MaximizedBounds = new Rectangle(work.Left - bounds.Left, work.Top - bounds.Top, work.Width, work.Height);
    }

    void PostWindowState()
    {
        if (workbench.CoreWebView2 == null || IsDisposed) return;
        try {
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {
                type = "window.state",
                maximized = WindowState == FormWindowState.Maximized,
            }));
        } catch {}
    }

    protected override CreateParams CreateParams
    {
        get {
            var cp = base.CreateParams;
            cp.Style |= 0x00080000 | 0x00020000; // WS_SYSMENU | WS_MINIMIZEBOX (required by Win11 taskbar for dynamic WM_SETICON)
            return cp;
        }
    }

    protected override void WndProc(ref Message m)
    {
        const int WM_NCHITTEST = 0x0084;
        if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal) {
            var cursor = PointToClient(new Point(m.LParam.ToInt32() & 0xFFFF, (m.LParam.ToInt32() >> 16) & 0xFFFF));
            const int grip = 6;
            bool left = cursor.X < grip;
            bool right = cursor.X >= ClientSize.Width - grip;
            bool top = cursor.Y < grip;
            bool bottom = cursor.Y >= ClientSize.Height - grip;
            if (top && left) { m.Result = (IntPtr)13; return; }
            if (top && right) { m.Result = (IntPtr)14; return; }
            if (bottom && left) { m.Result = (IntPtr)16; return; }
            if (bottom && right) { m.Result = (IntPtr)17; return; }
            if (left) { m.Result = (IntPtr)10; return; }
            if (right) { m.Result = (IntPtr)11; return; }
            if (top) { m.Result = (IntPtr)12; return; }
            if (bottom) { m.Result = (IntPtr)15; return; }
        }
        base.WndProc(ref m);
    }

    void FitToScreen()
    {
        if (WindowState != FormWindowState.Normal) return;
        var screen = Screen.FromControl(this).WorkingArea;
        var width = Math.Min(Width, screen.Width);
        var height = Math.Min(Height, screen.Height);
        var left = Math.Max(screen.Left, Math.Min(Left, screen.Right - width));
        var top = Math.Max(screen.Top, Math.Min(Top, screen.Bottom - height));
        var fitted = new Rectangle(left, top, width, height);
        if (fitted != Bounds) Bounds = fitted;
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
        } else if (action == "window.minimize") {
            WindowState = FormWindowState.Minimized;
        } else if (action == "window.maximize") {
            UpdateMaximizedBounds(Screen.FromControl(this));
            WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            PostWindowState();
        } else if (action == "window.close") {
            Close();
        } else if (action == "window.icon") {
            var png = TextValue(message, "png");
            if (!String.IsNullOrEmpty(png) && png.Length <= 262144) ApplyDynamicIcon(png);
        } else if (action == "window.drag") {
            if (WindowState == FormWindowState.Maximized) {
                var screen = Screen.FromControl(this).WorkingArea;
                var mouse = Cursor.Position;
                var ratio = screen.Width > 0 ? (double)(mouse.X - screen.Left) / screen.Width : 0.5;
                WindowState = FormWindowState.Normal;
                Location = new Point(mouse.X - (int)(Width * ratio), Math.Max(screen.Top, mouse.Y - 18));
            }
            ReleaseCapture();
            SendMessage(Handle, 0x00A1, (IntPtr)2, IntPtr.Zero);
            UpdateMaximizedBounds(Screen.FromControl(this));
        } else if (action == "chat.layout") {
            slots.Clear();
            object overlay;
            updatePill = Rectangle.Empty;
            if (message.TryGetValue("updatePill", out overlay)) TryBounds(overlay as Dictionary<string, object>, out updatePill);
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
            Func<bool> isCurrent = () => !closingForm && pendingChats.ContainsKey(key) && pendingChats[key] == attempt;
            try {
                var chat = await OpenChat(key, next => {
                    LogChatDock(key, stage, true);
                    stage = next;
                }, isCurrent);
                if (chat == null) return;
                object current;
                if (closingForm || !pendingChats.TryGetValue(key, out current) || current != attempt) {
                    CloseChat(chat);
                    LogChatDock(key, stage, true);
                    return;
                }
                chats[key] = chat;
                UpdateDockedWindows();
                LogChatDock(key, stage, true);
                Report(true, "Live chat ready.", TextValue(message, "pane"), TextValue(message, "account"), chat.SkinPath);
            } catch (Exception) {
                LogChatDock(key, stage, false);
                object current;
                if (pendingChats.TryGetValue(key, out current) && current == attempt) {
                    DockedChat chat;
                    if (chats.TryGetValue(key, out chat)) {
                        chats.Remove(key);
                        CloseChat(chat);
                    }
                    Report(false, "Could not open this chat", TextValue(message, "pane"), key, stage: stage);
                }
            } finally {
                object current;
                if (pendingChats.TryGetValue(key, out current) && current == attempt) pendingChats.Remove(key);
            }
        }
    }

    void LogChatDock(string account, string stage, bool ok)
    {
        var directory = Path.Combine(workspace, ".jackalope");
        var path = Path.Combine(directory, "chat-dock.log");
        try {
            Directory.CreateDirectory(directory);
            var lines = File.Exists(path) ? File.ReadAllLines(path) : new string[0];
            var keep = Math.Min(lines.Length, 199);
            var updated = new string[keep + 1];
            Array.Copy(lines, lines.Length - keep, updated, 0, keep);
            updated[keep] = DateTime.UtcNow.ToString("o") + " " + account + " " + stage + " " + (ok ? "ok" : "fail");
            File.WriteAllLines(path, updated);
        } catch (IOException) { }
          catch (UnauthorizedAccessException) { }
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

    void UpdateDockedWindows()
    {
        foreach (var item in chats) {
            Rectangle bounds;
            if (!slots.TryGetValue(item.Key, out bounds)) {
                if (item.Value.Panel.Visible) ++item.Value.RepaintGeneration;
                item.Value.Panel.Hide();
                continue;
            }
            bool wasVisible = item.Value.Panel.Visible;
            var previousBounds = item.Value.Panel.Bounds;
            item.Value.Panel.Bounds = bounds;
            var previousRegion = item.Value.Panel.Region;
            if (updatePill.IntersectsWith(bounds)) {
                var clip = Rectangle.Intersect(updatePill, bounds);
                clip.Offset(-bounds.X, -bounds.Y);
                var region = new Region(new Rectangle(Point.Empty, bounds.Size));
                region.Exclude(clip);
                item.Value.Panel.Region = region;
            } else if (previousRegion != null) item.Value.Panel.Region = null;
            if (previousRegion != null) previousRegion.Dispose();
            MoveDockedWindow(item.Value.Window, bounds.Width, bounds.Height);
            item.Value.Panel.Show();
            item.Value.Panel.BringToFront();
            if (!wasVisible || previousBounds.Location != bounds.Location) RefreshDockedWindow(item.Value);
        }
    }

    async void RefreshDockedWindow(DockedChat chat)
    {
        var window = chat.Window;
        var generation = ++chat.RepaintGeneration;
        foreach (int delay in new[] { 100, 500, 900 }) {
            await Task.Delay(delay);
            if (generation != chat.RepaintGeneration || chat.Panel.IsDisposed || !IsWindow(window)) return;
            if (!chat.Panel.Visible) continue;
            var size = chat.Panel.ClientSize;
            SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame);
            RedrawWindow(window, IntPtr.Zero, IntPtr.Zero, 0x0001 | 0x0080 | 0x0100);
            MoveDockedWindow(window, size.Width + 1, size.Height);
            MoveDockedWindow(window, size.Width, size.Height);
        }
    }

    static void MoveDockedWindow(IntPtr window, int width, int height)
    {
        var pad = Math.Max(0, GetSystemMetrics(32) + GetSystemMetrics(92));
        MoveWindow(window, -pad, 0, width + pad * 2, height + pad, true);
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

    async Task<DockedChat> OpenChat(string id, Action<string> startStage, Func<bool> isCurrent)
    {
        var existing = new HashSet<IntPtr>(BrowserWindows(false));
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
                    var reply = json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                    throw new InvalidOperationException(TextValue(reply, "error"), error);
                }
            }
        }
        var launchedPid = Convert.ToUInt32(launch["pid"]);
        var profile = TextValue(launch, "profileStore");
        startStage("discovery");
        var elapsed = Stopwatch.StartNew();
        while (isCurrent() && elapsed.ElapsedMilliseconds < 15000) {
            foreach (var candidate in BrowserWindows(true)) {
                if (existing.Contains(candidate)) continue;
                uint pid;
                GetWindowThreadProcessId(candidate, out pid);
                if (pid == launchedPid || (pid != 0 && await Task.Run(() => MatchesProfile(pid, profile)))) {
                    if (!isCurrent()) return null;
                    if (elapsed.ElapsedMilliseconds >= 15000) break;
                    startStage("dock");
                    var chat = DockWindow(candidate);
                    chat.SkinPath = TextValue(launch, "skinPath");
                    return chat;
                }
            }
            var remaining = 15000 - (int)elapsed.ElapsedMilliseconds;
            if (remaining > 0) await Task.Delay(Math.Min(50, remaining));
        }
        if (!isCurrent()) return null;
        throw new InvalidOperationException("The browser did not provide a new window for this account.");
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
        var panel = new BrowserPanel { Visible = false, BrowserWindow = window, BackColor = ColorTranslator.FromHtml("#050806") };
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

    static void CloseChat(DockedChat chat)
    {
        if (IsWindow(chat.Window)) {
            SetParent(chat.Window, IntPtr.Zero);
            SetWindowLong(chat.Window, WindowStyle, chat.OriginalStyle);
            SetWindowPos(chat.Window, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame);
            PostMessage(chat.Window, 0x0010, IntPtr.Zero, IntPtr.Zero);
        }
        chat.Panel.Dispose();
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

    void Report(bool ok, string message, string pane = null, string account = null, string skinPath = null, string stage = null)
    {
        if (!IsDisposed && workbench.CoreWebView2 != null)
            workbench.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "chat.status", ok, message, pane, account, skinPath, stage }));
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

    delegate bool EnumCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback callback, IntPtr parameter);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int limit);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr window, IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] static extern bool RedrawWindow(IntPtr window, IntPtr updateRect, IntPtr updateRegion, uint flags);
    [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool redraw);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] static extern IntPtr SetClassLongPtr(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("shell32.dll")] static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
}
