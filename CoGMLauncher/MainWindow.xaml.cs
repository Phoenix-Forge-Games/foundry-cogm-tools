using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using UiButton = Wpf.Ui.Controls.Button;
using UiTextBox = Wpf.Ui.Controls.TextBox;
using UiPasswordBox = Wpf.Ui.Controls.PasswordBox;

namespace CoGMLauncher;

public partial class MainWindow : Wpf.Ui.Controls.FluentWindow
{
    private LauncherConfig Config => AppState.Config;
    private (string tag, string assetUrl)? _pendingUpdate;

    private readonly Dictionary<string, FrameworkElement> _bridgeFields = new();
    private readonly Dictionary<string, FrameworkElement> _recorderFields = new();
    private readonly Dictionary<string, TextBlock> _statusTexts = new();

    public MainWindow()
    {
        InitializeComponent();

        RepoUrlBox.Text = Config.RepoUrl;
        ReposDirBox.Text = Config.ReposDir;
        PatBox.Password = Config.GitHubPat;
        NodePathBox.Text = Config.NodePath;
        VersionText.Text = $"Installed launcher version: {UpdateService.Current}";

        WireRunner(AppDef.Bridge, BridgeConsole);
        WireRunner(AppDef.Recorder, RecorderConsole);

        BuildControlCards();
        BuildEnvForm(AppDef.Bridge, BridgeEnvPanel, _bridgeFields);
        BuildEnvForm(AppDef.Recorder, RecorderEnvPanel, _recorderFields);

        Closing += (_, _) => { foreach (var r in AppState.Runners.Values) r.Stop(); };
    }

    private ToolRunner Runner(AppDef a) => AppState.Runners[a.Key];
    private Action<string> LogTo(TextBox box) => line => Dispatcher.Invoke(() => { box.AppendText(line + Environment.NewLine); box.ScrollToEnd(); });

    private void WireRunner(AppDef app, TextBox console)
    {
        var r = Runner(app);
        r.NodePath = Config.NodePath;
        r.Folder = Config.WorkingDir(app);
        r.Output += LogTo(console);
        r.StatusChanged += _ => Dispatcher.Invoke(RefreshCards);
    }

    // ---------- Control tab: app cards ----------
    private void BuildControlCards()
    {
        ControlPanel.Children.Clear();
        _statusTexts.Clear();
        var header = new TextBlock { Text = "Control", FontSize = 20, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 12) };
        ControlPanel.Children.Add(header);
        foreach (var app in AppDef.All) ControlPanel.Children.Add(BuildCard(app));
        RefreshCards();
    }

    private FrameworkElement BuildCard(AppDef app)
    {
        var card = new Wpf.Ui.Controls.Card { Margin = new Thickness(0, 0, 0, 12) };
        var panel = new StackPanel();
        var title = new TextBlock { Text = app.Display, FontSize = 15, FontWeight = FontWeights.SemiBold };
        var status = new TextBlock { Margin = new Thickness(0, 2, 0, 8), Opacity = 0.85 };
        _statusTexts[app.Key] = status;

        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        var install = new UiButton { Content = "Install / Update", Margin = new Thickness(0, 0, 8, 0) };
        install.Click += async (_, _) => await InstallUpdate(app);
        var start = new UiButton { Content = "▶ Start", Appearance = Wpf.Ui.Controls.ControlAppearance.Primary, Margin = new Thickness(0, 0, 8, 0) };
        start.Click += (_, _) => StartApp(app);
        var stop = new UiButton { Content = "■ Stop" };
        stop.Click += (_, _) => Runner(app).Stop();
        buttons.Children.Add(install);
        buttons.Children.Add(start);
        buttons.Children.Add(stop);

        panel.Children.Add(title);
        panel.Children.Add(status);
        panel.Children.Add(buttons);
        card.Content = panel;
        return card;
    }

    private void RefreshCards()
    {
        foreach (var app in AppDef.All)
        {
            if (!_statusTexts.TryGetValue(app.Key, out var st)) continue;
            var r = Runner(app);
            var installed = GitService.IsCloned(Config.ReposDir) && Directory.Exists(Config.WorkingDir(app));
            var state = r.Status switch { ToolStatus.Running => "🟢 Running", ToolStatus.Error => "🔴 Error", _ => "⚪ Stopped" };
            st.Text = installed ? $"{state}   ·   {Config.WorkingDir(app)}" : "⚙ Not installed — click Install / Update";
        }
    }

    // ---------- Install / update (git + npm) ----------
    private async Task InstallUpdate(AppDef app)
    {
        var console = app.Key == AppDef.Bridge.Key ? BridgeConsole : RecorderConsole;
        var log = LogTo(console);
        var ok = await GitService.CloneOrPull(Config.RepoUrl, Config.ReposDir, Config.GitHubPat, log);
        if (!ok) { log("[install] git step failed — check the URL, token, and that git is installed."); return; }
        log("[install] Running npm install…");
        var code = await RunCmd("npm install", Config.WorkingDir(app), log);
        log(code == 0 ? "[install] Done." : $"[install] npm install exited {code}.");
        Dispatcher.Invoke(() =>
        {
            BuildEnvForm(app, app.Key == AppDef.Bridge.Key ? BridgeEnvPanel : RecorderEnvPanel,
                app.Key == AppDef.Bridge.Key ? _bridgeFields : _recorderFields);
            RefreshCards();
        });
    }

    private static async Task<int> RunCmd(string command, string cwd, Action<string> log)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "cmd.exe", Arguments = "/c " + command, WorkingDirectory = cwd,
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
        };
        try
        {
            using var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
            p.OutputDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
            p.ErrorDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
            p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
            await p.WaitForExitAsync();
            return p.ExitCode;
        }
        catch (Exception ex) { log("[cmd] ERROR: " + ex.Message); return -1; }
    }

    // ---------- Env key forms ----------
    private void BuildEnvForm(AppDef app, StackPanel panel, Dictionary<string, FrameworkElement> store)
    {
        panel.Children.Clear();
        store.Clear();
        var fields = EnvFile.ParseExample(Path.Combine(Config.WorkingDir(app), ".env.example"));
        if (fields.Count == 0)
        {
            panel.Children.Add(new TextBlock { Text = "Install / Update this app first to load its keys.", Opacity = 0.7, Margin = new Thickness(0, 8, 0, 0) });
            return;
        }
        var existing = EnvFile.ReadEnv(Path.Combine(Config.WorkingDir(app), ".env"));
        var saved = Config.Env.TryGetValue(app.Key, out var s) ? s : new();
        foreach (var f in fields)
        {
            panel.Children.Add(new TextBlock
            {
                Text = f.Key + (string.IsNullOrEmpty(f.Comment) ? "" : "   —   " + f.Comment),
                Margin = new Thickness(0, 10, 0, 2), Opacity = 0.85, TextWrapping = TextWrapping.Wrap,
            });
            var val = saved.TryGetValue(f.Key, out var sv) && !string.IsNullOrEmpty(sv) ? sv
                    : existing.TryGetValue(f.Key, out var ev) ? ev : f.Default;
            if (EnvFile.IsSecret(f.Key)) { var pb = new UiPasswordBox { Password = val }; store[f.Key] = pb; panel.Children.Add(pb); }
            else { var tb = new UiTextBox { Text = val }; store[f.Key] = tb; panel.Children.Add(tb); }
        }
    }

    private Dictionary<string, string> ReadForm(Dictionary<string, FrameworkElement> store)
    {
        var d = new Dictionary<string, string>();
        foreach (var kv in store)
            d[kv.Key] = kv.Value switch { UiPasswordBox p => p.Password, UiTextBox t => t.Text, _ => "" };
        return d;
    }

    private void SaveApp(AppDef app, Dictionary<string, FrameworkElement> store)
    {
        var vals = ReadForm(store);
        Config.Env[app.Key] = vals;
        Config.Save();
        var fields = EnvFile.ParseExample(Path.Combine(Config.WorkingDir(app), ".env.example"));
        if (fields.Count > 0) EnvFile.WriteEnv(Path.Combine(Config.WorkingDir(app), ".env"), fields, vals);
    }

    private void SaveBridge_Click(object sender, RoutedEventArgs e) => SaveApp(AppDef.Bridge, _bridgeFields);
    private void SaveRecorder_Click(object sender, RoutedEventArgs e) => SaveApp(AppDef.Recorder, _recorderFields);

    // ---------- Start ----------
    private void StartApp(AppDef app)
    {
        SaveApp(app, app.Key == AppDef.Bridge.Key ? _bridgeFields : _recorderFields); // write latest .env first
        var r = Runner(app);
        r.NodePath = Config.NodePath;
        r.Folder = Config.WorkingDir(app);
        r.Start();
    }

    // ---------- Settings ----------
    private void SaveSettings_Click(object sender, RoutedEventArgs e)
    {
        Config.RepoUrl = RepoUrlBox.Text.Trim();
        Config.ReposDir = ReposDirBox.Text.Trim();
        Config.GitHubPat = PatBox.Password;
        Config.NodePath = string.IsNullOrWhiteSpace(NodePathBox.Text) ? "node" : NodePathBox.Text.Trim();
        Config.Save();
        foreach (var app in AppDef.All) { var r = Runner(app); r.NodePath = Config.NodePath; r.Folder = Config.WorkingDir(app); }
        RefreshCards();
    }

    // ---------- Updates ----------
    private async void CheckUpdate_Click(object sender, RoutedEventArgs e)
    {
        UpdateLog.Clear();
        void L(string s) => Dispatcher.Invoke(() => { UpdateLog.AppendText(s + Environment.NewLine); UpdateLog.ScrollToEnd(); });
        try
        {
            L("Checking latest release…");
            var rel = await UpdateService.GetLatest(Config);
            if (rel == null) { L("No release found."); return; }
            L($"Latest: {rel.Value.tag}  ·  installed: {UpdateService.Current}");
            if (UpdateService.IsNewer(rel.Value.tag)) { _pendingUpdate = rel; UpdateBtn.IsEnabled = true; L("Update available — click Download & Install."); }
            else L("You're up to date.");
        }
        catch (Exception ex) { L("Error: " + ex.Message + " (check the GitHub token)"); }
    }

    private async void Update_Click(object sender, RoutedEventArgs e)
    {
        if (_pendingUpdate == null) return;
        void L(string s) => Dispatcher.Invoke(() => { UpdateLog.AppendText(s + Environment.NewLine); UpdateLog.ScrollToEnd(); });
        try { await UpdateService.DownloadAndApply(_pendingUpdate.Value, Config, L); }
        catch (Exception ex) { L("Update failed: " + ex.Message); }
    }
}
