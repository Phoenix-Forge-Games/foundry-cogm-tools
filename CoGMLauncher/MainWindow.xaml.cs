using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using UiButton = Wpf.Ui.Controls.Button;
using UiTextBox = Wpf.Ui.Controls.TextBox;
using UiPasswordBox = Wpf.Ui.Controls.PasswordBox;

namespace CoGMLauncher;

public partial class MainWindow : Wpf.Ui.Controls.FluentWindow
{
    private LauncherConfig Config => AppState.Config;
    private (string tag, string assetUrl)? _pendingUpdate;
    private bool _settingsLoaded;

    private readonly Dictionary<string, FrameworkElement> _bridgeFields = new();
    private readonly Dictionary<string, FrameworkElement> _recorderFields = new();
    private readonly Dictionary<string, AppCard> _cards = new();

    private static readonly SolidColorBrush Red = new(Color.FromRgb(0xF0, 0x47, 0x47));
    private static readonly SolidColorBrush Green = new(Color.FromRgb(0x43, 0xB5, 0x81));

    /// <summary>Per-app Control-tab widgets.</summary>
    private sealed class AppCard
    {
        public UiButton Install = null!, Start = null!, Stop = null!;
        public TextBlock Status = null!;
        public Wpf.Ui.Controls.ProgressRing Ring = null!;
        public bool Busy;
    }

    public MainWindow()
    {
        InitializeComponent();

        RepoUrlBox.Text = Config.RepoUrl;
        ReposDirBox.Text = Config.ReposDir;
        PatBox.Password = Config.GitHubPat;
        NodePathBox.Text = Config.NodePath;
        VersionText.Text = $"Installed launcher version: {UpdateService.Current}";

        // Wire dirty-tracking after seeding values so initial load doesn't flag "unsaved".
        RepoUrlBox.TextChanged += (_, _) => MarkSettingsDirty();
        ReposDirBox.TextChanged += (_, _) => MarkSettingsDirty();
        NodePathBox.TextChanged += (_, _) => MarkSettingsDirty();
        PatBox.PasswordChanged += (_, _) => MarkSettingsDirty();

        WireRunner(AppDef.Bridge, BridgeConsole);
        WireRunner(AppDef.Recorder, RecorderConsole);

        BuildControlCards();
        BuildEnvForm(AppDef.Bridge, BridgeEnvPanel, _bridgeFields);
        BuildEnvForm(AppDef.Recorder, RecorderEnvPanel, _recorderFields);

        _settingsLoaded = true;
        Closing += (_, _) => { foreach (var r in AppState.Runners.Values) r.Stop(); };
    }

    private ToolRunner Runner(AppDef a) => AppState.Runners[a.Key];
    private Action<string> LogTo(TextBox box) => line => Dispatcher.Invoke(() => { box.AppendText(line + Environment.NewLine); box.ScrollToEnd(); });
    private bool Installed(AppDef a) => File.Exists(Path.Combine(Config.WorkingDir(a), "package.json"));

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
        _cards.Clear();
        ControlPanel.Children.Add(new TextBlock { Text = "Control", FontSize = 20, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 12) });
        foreach (var app in AppDef.All) ControlPanel.Children.Add(BuildCard(app));
        RefreshCards();
    }

    private FrameworkElement BuildCard(AppDef app)
    {
        var ac = new AppCard();
        var card = new Wpf.Ui.Controls.Card { Margin = new Thickness(0, 0, 0, 12) };
        var panel = new StackPanel();
        panel.Children.Add(new TextBlock { Text = app.Display, FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) });

        var row = new Grid();
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        ac.Install = new UiButton { Content = "Install / Update", Margin = new Thickness(0, 0, 8, 0) };
        ac.Install.Click += async (_, _) => await InstallUpdate(app);
        ac.Start = new UiButton { Content = "▶ Start", Appearance = Wpf.Ui.Controls.ControlAppearance.Primary, Margin = new Thickness(0, 0, 8, 0), Visibility = Visibility.Collapsed };
        ac.Start.Click += (_, _) => StartApp(app);
        ac.Stop = new UiButton { Content = "■ Stop", Visibility = Visibility.Collapsed };
        ac.Stop.Click += (_, _) => Runner(app).Stop();
        buttons.Children.Add(ac.Install);
        buttons.Children.Add(ac.Start);
        buttons.Children.Add(ac.Stop);
        Grid.SetColumn(buttons, 0);

        var statusStack = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
        ac.Ring = new Wpf.Ui.Controls.ProgressRing { IsIndeterminate = true, Width = 18, Height = 18, Margin = new Thickness(0, 0, 8, 0), Visibility = Visibility.Collapsed };
        ac.Status = new TextBlock { VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
        statusStack.Children.Add(ac.Ring);
        statusStack.Children.Add(ac.Status);
        Grid.SetColumn(statusStack, 1);

        row.Children.Add(buttons);
        row.Children.Add(statusStack);
        panel.Children.Add(row);
        card.Content = panel;
        _cards[app.Key] = ac;
        return card;
    }

    private static void SetStatus(AppCard ac, string text, SolidColorBrush? brush)
    {
        ac.Status.Text = text;
        if (brush == null) ac.Status.ClearValue(TextBlock.ForegroundProperty);
        else ac.Status.Foreground = brush;
    }

    // Visibility/enabled only — never touches the status text (so terminal messages survive).
    private void UpdateButtons(AppDef app, AppCard ac)
    {
        var installed = Installed(app);
        ac.Install.Content = installed ? "Update" : "Install / Update";
        ac.Start.Visibility = installed ? Visibility.Visible : Visibility.Collapsed;
        ac.Stop.Visibility = installed ? Visibility.Visible : Visibility.Collapsed;
        var running = Runner(app).Status == ToolStatus.Running;
        ac.Start.IsEnabled = installed && !running;
        ac.Stop.IsEnabled = installed && running;
    }

    private void RefreshCards()
    {
        foreach (var app in AppDef.All)
        {
            if (!_cards.TryGetValue(app.Key, out var ac)) continue;
            UpdateButtons(app, ac);
            if (ac.Busy) continue; // install flow owns the status line
            if (!Installed(app)) { SetStatus(ac, "Not installed — click Install", null); continue; }
            switch (Runner(app).Status)
            {
                case ToolStatus.Running: SetStatus(ac, "🟢 Running", Green); break;
                case ToolStatus.Error: SetStatus(ac, "🔴 Error — see console tab", Red); break;
                default: SetStatus(ac, "Installed — stopped", null); break;
            }
        }
    }

    // ---------- Install / update ----------
    private async Task InstallUpdate(AppDef app)
    {
        var ac = _cards[app.Key];
        if (ac.Busy) return;
        var console = app.Key == AppDef.Bridge.Key ? BridgeConsole : RecorderConsole;
        var log = LogTo(console);

        ac.Busy = true;
        ac.Install.IsEnabled = false;
        ac.Start.Visibility = Visibility.Collapsed;
        ac.Stop.Visibility = Visibility.Collapsed;
        ac.Ring.Visibility = Visibility.Visible;
        SetStatus(ac, "Downloading…", null);
        try
        {
            var ok = await GitService.Acquire(Config, Config.ReposDir, log);
            if (!ok) { SetStatus(ac, "Failed — see console tab", Red); return; }

            SetStatus(ac, "Installing dependencies…", null);
            log("[install] Running npm install…");
            var code = await RunCmd("npm install", Config.WorkingDir(app), log);
            if (code != 0) { SetStatus(ac, "npm failed — see console tab", Red); log($"[install] npm install exited {code}."); return; }

            log("[install] Done.");
            Dispatcher.Invoke(() => BuildEnvForm(app,
                app.Key == AppDef.Bridge.Key ? BridgeEnvPanel : RecorderEnvPanel,
                app.Key == AppDef.Bridge.Key ? _bridgeFields : _recorderFields));
            SetStatus(ac, "✅ Ready — fill keys, then Start", Green);
        }
        catch (Exception ex) { SetStatus(ac, "Error — see console tab", Red); log("[install] ERROR: " + ex.Message); }
        finally
        {
            ac.Busy = false;
            ac.Install.IsEnabled = true;
            ac.Ring.Visibility = Visibility.Collapsed;
            UpdateButtons(app, ac); // reveal Start/Stop if now installed, keep the status message
        }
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
    private void MarkSettingsDirty()
    {
        if (!_settingsLoaded) return;
        SaveSettingsBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Caution;
        UnsavedText.Visibility = Visibility.Visible;
    }

    private void SaveSettings_Click(object sender, RoutedEventArgs e)
    {
        Config.RepoUrl = RepoUrlBox.Text.Trim();
        Config.ReposDir = ReposDirBox.Text.Trim();
        Config.GitHubPat = PatBox.Password;
        Config.NodePath = string.IsNullOrWhiteSpace(NodePathBox.Text) ? "node" : NodePathBox.Text.Trim();
        Config.Save();
        foreach (var app in AppDef.All) { var r = Runner(app); r.NodePath = Config.NodePath; r.Folder = Config.WorkingDir(app); }
        SaveSettingsBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Secondary;
        UnsavedText.Visibility = Visibility.Collapsed;
        RefreshCards();
    }

    // ---------- Updates ----------
    private async void CheckUpdate_Click(object sender, RoutedEventArgs e)
    {
        UpdateLog.Clear();
        void L(string s) => Dispatcher.Invoke(() => { UpdateLog.AppendText(s + Environment.NewLine); UpdateLog.ScrollToEnd(); });
        CheckUpdateBtn.IsEnabled = false;
        UpdateBtn.IsEnabled = false;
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
        finally { CheckUpdateBtn.IsEnabled = true; }
    }

    private async void Update_Click(object sender, RoutedEventArgs e)
    {
        if (_pendingUpdate == null) return;
        void L(string s) => Dispatcher.Invoke(() => { UpdateLog.AppendText(s + Environment.NewLine); UpdateLog.ScrollToEnd(); });
        UpdateBtn.IsEnabled = false;
        CheckUpdateBtn.IsEnabled = false;
        try { await UpdateService.DownloadAndApply(_pendingUpdate.Value, Config, L); }
        catch (Exception ex) { L("Update failed: " + ex.Message); CheckUpdateBtn.IsEnabled = true; }
    }
}
