using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using UiButton = Wpf.Ui.Controls.Button;

namespace CoGMLauncher;

public partial class MainWindow : Wpf.Ui.Controls.FluentWindow
{
    private LauncherConfig Config => AppState.Config;
    private (string tag, string assetUrl)? _pendingUpdate;
    private bool _settingsLoaded;

    private readonly Dictionary<string, AppCard> _cards = new();

    private static readonly SolidColorBrush Red = new(Color.FromRgb(0xF0, 0x47, 0x47));
    private static readonly SolidColorBrush Green = new(Color.FromRgb(0x43, 0xB5, 0x81));
    private static readonly SolidColorBrush Amber = new(Color.FromRgb(0xE0, 0xA0, 0x30));

    // A tool's settings are "valid" when every required key has a real value.
    // Required = a secret key (KEY/TOKEN/PASSWORD/SECRET) that isn't commented
    // Optional/Leave-blank; a required key is unset if empty or still a placeholder.
    private bool SettingsValid(AppDef app)
    {
        var fields = EnvFile.ParseExample(Path.Combine(Config.WorkingDir(app), ".env.example"));
        if (fields.Count == 0) return true; // nothing to validate
        var saved = Config.Env.TryGetValue(app.Key, out var v) ? v : new();
        var existing = EnvFile.ReadEnv(Path.Combine(Config.WorkingDir(app), ".env"));
        foreach (var f in fields)
        {
            if (!FieldRequired(f)) continue;
            // Disk (.env) is the source of truth; fall back to the launcher cache, then default.
            var val = existing.TryGetValue(f.Key, out var ev) && !string.IsNullOrEmpty(ev) ? ev
                    : saved.TryGetValue(f.Key, out var sv) && !string.IsNullOrEmpty(sv) ? sv
                    : f.Default;
            if (IsPlaceholder(val)) return false;
        }
        return true;
    }

    private static bool FieldRequired(EnvField f)
    {
        if (!EnvFile.IsSecret(f.Key)) return false;
        var c = f.Comment.ToLowerInvariant();
        return !(c.Contains("optional") || c.Contains("leave blank") || c.Contains("leave it blank"));
    }

    private static bool IsPlaceholder(string val)
    {
        if (string.IsNullOrWhiteSpace(val)) return true;
        var v = val.ToLowerInvariant();
        return v.Contains("changeme") || v.Contains("change-me") || v.StartsWith("your-")
            || v.StartsWith("your ") || v.Contains("xxxx") || v.Contains("placeholder");
    }

    /// <summary>Per-app Control-tab widgets.</summary>
    private sealed class AppCard
    {
        public UiButton Install = null!, Settings = null!, Start = null!, Stop = null!;
        public TextBlock Status = null!;
        public Wpf.Ui.Controls.ProgressRing Ring = null!;
        public bool Busy;
    }

    public MainWindow()
    {
        InitializeComponent();

        ReposDirBox.Text = Config.ReposDir;
        PatBox.Password = Config.GitHubPat;
        NodePathBox.Text = Config.NodePath;
        VersionText.Text = $"Installed launcher version: {UpdateService.Current}";

        // Wire dirty-tracking after seeding values so initial load doesn't flag "unsaved".
        ReposDirBox.TextChanged += (_, _) => MarkSettingsDirty();
        NodePathBox.TextChanged += (_, _) => MarkSettingsDirty();
        PatBox.PasswordChanged += (_, _) => MarkSettingsDirty();

        WireRunner(AppDef.Bridge, BridgeConsole);
        WireRunner(AppDef.Recorder, RecorderConsole);

        BuildControlCards();
        SettingsView.CloseRequested += HideSettings;

        _settingsLoaded = true;
        Closing += (_, _) => { foreach (var r in AppState.Runners.Values) r.Stop(); };
    }

    private ToolRunner Runner(AppDef a) => AppState.Runners[a.Key];
    private Action<string> LogTo(TextBox box) => line => Dispatcher.Invoke(() => { box.AppendText(line + Environment.NewLine); box.ScrollToEnd(); });
    private bool Installed(AppDef a) => File.Exists(Path.Combine(Config.WorkingDir(a), "package.json"));
    private TextBox ConsoleFor(AppDef a) => a.Key == AppDef.Bridge.Key ? BridgeConsole : RecorderConsole;

    private void WireRunner(AppDef app, TextBox console)
    {
        var r = Runner(app);
        r.NodePath = Config.NodePath;
        r.Folder = Config.WorkingDir(app);
        r.LogDir = Config.LogsDir;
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
        var card = new Wpf.Ui.Controls.Card { Margin = new Thickness(0, 0, 0, 20) };
        var panel = new StackPanel();
        panel.Children.Add(new TextBlock { Text = app.Display, FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) });

        var row = new Grid();
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var buttons = new StackPanel { Orientation = Orientation.Horizontal };
        ac.Install = new UiButton { Content = "Install / Update", Margin = new Thickness(0, 0, 8, 0) };
        ac.Install.Click += async (_, _) => await InstallUpdate(app);
        ac.Settings = new UiButton { Content = "⚙ Settings", Margin = new Thickness(0, 0, 8, 0), Visibility = Visibility.Collapsed };
        ac.Settings.Click += (_, _) => OpenSettings(app);
        ac.Start = new UiButton { Content = "▶ Start", Appearance = Wpf.Ui.Controls.ControlAppearance.Primary, Margin = new Thickness(0, 0, 8, 0), Visibility = Visibility.Collapsed };
        ac.Start.Click += (_, _) => StartApp(app);
        ac.Stop = new UiButton { Content = "■ Stop", Visibility = Visibility.Collapsed };
        ac.Stop.Click += (_, _) => Runner(app).Stop();
        buttons.Children.Add(ac.Install);
        buttons.Children.Add(ac.Settings);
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
        ac.Settings.Visibility = installed ? Visibility.Visible : Visibility.Collapsed;
        ac.Start.Visibility = installed ? Visibility.Visible : Visibility.Collapsed;
        ac.Stop.Visibility = installed ? Visibility.Visible : Visibility.Collapsed;
        var running = Runner(app).Status == ToolStatus.Running;
        // Play only when installed, settings valid, and not already running.
        ac.Start.IsEnabled = installed && !running && SettingsValid(app);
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
                case ToolStatus.Error: SetStatus(ac, "🔴 Error — see log (Open Log)", Red); break;
                default:
                    if (!SettingsValid(app)) SetStatus(ac, "⚠ Settings invalid — please click Settings to validate", Amber);
                    else SetStatus(ac, "✅ Ready — click Start", null);
                    break;
            }
        }
    }

    // ---------- Install / update ----------
    private async Task InstallUpdate(AppDef app)
    {
        var ac = _cards[app.Key];
        if (ac.Busy) return;
        var log = LogTo(ConsoleFor(app));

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
            // Only nudge toward Settings when the settings are actually invalid; otherwise
            // it's ready to start (don't prompt for a settings check on every update).
            if (SettingsValid(app)) SetStatus(ac, "✅ Ready — click Start", Green);
            else SetStatus(ac, "⚠ Settings needed — click Settings", Amber);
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

    // ---------- Per-app settings popout + log ----------
    private void BridgeSettings_Click(object sender, RoutedEventArgs e) => OpenSettings(AppDef.Bridge);
    private void RecorderSettings_Click(object sender, RoutedEventArgs e) => OpenSettings(AppDef.Recorder);
    private void BridgeLog_Click(object sender, RoutedEventArgs e) => OpenLog(AppDef.Bridge);
    private void RecorderLog_Click(object sender, RoutedEventArgs e) => OpenLog(AppDef.Recorder);

    // Settings open INLINE in the Control tab, replacing the app cards (with a close X and
    // Save/Close at the bottom). SettingsView.CloseRequested is wired once in the constructor.
    private void OpenSettings(AppDef app)
    {
        SettingsView.Load(app);
        ControlScroll.Visibility = Visibility.Collapsed;
        SettingsView.Visibility = Visibility.Visible;
        Tabs.SelectedIndex = 0; // ensure the Control tab is fronted
    }

    private void HideSettings()
    {
        SettingsView.Visibility = Visibility.Collapsed;
        ControlScroll.Visibility = Visibility.Visible;
        RefreshCards(); // re-validate after editing keys
    }

    private void OpenLog(AppDef app)
    {
        var path = Runner(app).LatestLogPath();
        if (path == null || !File.Exists(path))
        {
            LogTo(ConsoleFor(app))("[launcher] No log file yet — start the app first.");
            return;
        }
        try { Process.Start(new ProcessStartInfo { FileName = path, UseShellExecute = true }); }
        catch (Exception ex) { LogTo(ConsoleFor(app))("[launcher] Couldn't open log: " + ex.Message); }
    }

    // Reconcile the tool's .env just before launching. The on-disk .env is the source
    // of truth: we start from the launcher's cached values, then let every non-empty
    // value already in the .env win. This means direct file edits (e.g. BRIDGE_PLAYER_KEYS
    // pasted straight into .env, or a bridge tool rewriting it) survive a launch, while
    // changes made in the app — which are written to .env on Save — are also respected.
    private void WriteEnvFile(AppDef app)
    {
        var dir = Config.WorkingDir(app);
        var fields = EnvFile.ParseExample(Path.Combine(dir, ".env.example"));
        if (fields.Count == 0) return;
        var vals = new Dictionary<string, string>(Config.Env.TryGetValue(app.Key, out var v) ? v : new());
        foreach (var kv in EnvFile.ReadEnv(Path.Combine(dir, ".env")))
            if (!string.IsNullOrEmpty(kv.Value)) vals[kv.Key] = kv.Value;
        EnvFile.WriteEnv(Path.Combine(dir, ".env"), fields, vals);
    }

    // ---------- Start ----------
    private void StartApp(AppDef app)
    {
        if (!SettingsValid(app))
        {
            LogTo(ConsoleFor(app))("[launcher] Settings invalid — open Settings and fill the required keys first.");
            RefreshCards();
            return;
        }
        ConsoleFor(app).Clear(); // fresh console per session; the previous run stays visible until now
        WriteEnvFile(app);
        var r = Runner(app);
        r.NodePath = Config.NodePath;
        r.Folder = Config.WorkingDir(app);
        r.LogDir = Config.LogsDir;
        r.Start();
    }

    // ---------- Settings tab ----------
    private void MarkSettingsDirty()
    {
        if (!_settingsLoaded) return;
        SaveSettingsBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Caution;
        UnsavedText.Visibility = Visibility.Visible;
    }

    private void SaveSettings_Click(object sender, RoutedEventArgs e)
    {
        Config.ReposDir = ReposDirBox.Text.Trim();
        Config.GitHubPat = PatBox.Password;
        Config.NodePath = string.IsNullOrWhiteSpace(NodePathBox.Text) ? "node" : NodePathBox.Text.Trim();
        Config.Save();
        foreach (var app in AppDef.All) { var r = Runner(app); r.NodePath = Config.NodePath; r.Folder = Config.WorkingDir(app); r.LogDir = Config.LogsDir; }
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
