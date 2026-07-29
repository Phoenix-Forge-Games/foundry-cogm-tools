using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using UiTextBox = Wpf.Ui.Controls.TextBox;
using UiPasswordBox = Wpf.Ui.Controls.PasswordBox;
using UiButton = Wpf.Ui.Controls.Button;

namespace CoGMLauncher;

/// <summary>Inline env-key editor for one tool, hosted in the Control tab (it replaces
/// the app cards while open). Dirty-tracked; raises <see cref="CloseRequested"/> when the
/// user closes it. The on-disk .env is the source of truth: the form is populated from it,
/// and Save writes back to it (and the launcher config). The bridge's BRIDGE_PLAYER_KEYS
/// is edited as a table rather than raw JSON.</summary>
public partial class AppSettingsView : UserControl
{
    private const string PlayerKeysField = "BRIDGE_PLAYER_KEYS";

    /// <summary>Raised when the view should be dismissed (X or Close, after any save prompt).</summary>
    public event Action? CloseRequested;

    private AppDef? _app;
    private readonly Dictionary<string, FrameworkElement> _fields = new();
    private readonly List<PlayerRow> _playerRows = new();
    private StackPanel? _playerRowsPanel;
    private bool _hasPlayerTable;
    private bool _loaded;
    private bool _dirty;
    private static LauncherConfig Config => AppState.Config;

    public AppSettingsView() => InitializeComponent();

    private string ExamplePath => Path.Combine(Config.WorkingDir(_app!), ".env.example");
    private string EnvPath => Path.Combine(Config.WorkingDir(_app!), ".env");

    /// <summary>Load (or reload) the form for a tool. Call before showing the view.</summary>
    public void Load(AppDef app)
    {
        _app = app;
        TitleText.Text = $"{app.Display} — Settings & Keys";
        _loaded = false;
        BuildForm();
        _loaded = true;
        _dirty = false;
        UnsavedText.Visibility = Visibility.Collapsed;
        SaveBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Primary;
    }

    private void BuildForm()
    {
        EnvPanel.Children.Clear();
        _fields.Clear();
        _playerRows.Clear();
        _playerRowsPanel = null;
        _hasPlayerTable = false;
        if (_app == null) return;

        var fields = EnvFile.ParseExample(ExamplePath);
        if (fields.Count == 0)
        {
            EnvPanel.Children.Add(new TextBlock
            {
                Text = "Install / Update this app first (Control tab) to load its keys.",
                Opacity = 0.7, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0),
            });
            SaveBtn.IsEnabled = false;
            return;
        }
        SaveBtn.IsEnabled = true;

        // Disk (.env) is the source of truth: show what's actually there first, then any
        // launcher-cached value, then the example default.
        var existing = EnvFile.ReadEnv(EnvPath);
        var saved = Config.Env.TryGetValue(_app.Key, out var s) ? s : new();
        foreach (var f in fields)
        {
            EnvPanel.Children.Add(new TextBlock
            {
                Text = f.Key + (string.IsNullOrEmpty(f.Comment) ? "" : "   —   " + f.Comment),
                Margin = new Thickness(0, 10, 0, 2), Opacity = 0.85, TextWrapping = TextWrapping.Wrap,
            });
            var val = existing.TryGetValue(f.Key, out var ev) && !string.IsNullOrEmpty(ev) ? ev
                    : saved.TryGetValue(f.Key, out var sv) && !string.IsNullOrEmpty(sv) ? sv
                    : f.Default;

            if (f.Key == PlayerKeysField)
            {
                BuildPlayerTable(val);
                continue;
            }
            if (EnvFile.IsSecret(f.Key))
            {
                var pb = new UiPasswordBox { Password = val };
                pb.PasswordChanged += (_, _) => MarkDirty();
                _fields[f.Key] = pb; EnvPanel.Children.Add(pb);
            }
            else
            {
                var tb = new UiTextBox { Text = val };
                tb.TextChanged += (_, _) => MarkDirty();
                _fields[f.Key] = tb; EnvPanel.Children.Add(tb);
            }
        }
    }

    // ---------- Player-keys table (bridge) ----------

    private sealed class PlayerRow
    {
        public Grid Container = null!;
        public UiTextBox Name = null!, UserId = null!;
        public UiPasswordBox Key = null!;
        public CheckBox Write = null!;
    }

    private void BuildPlayerTable(string jsonVal)
    {
        _hasPlayerTable = true;

        var header = MakePlayerGrid();
        header.Margin = new Thickness(0, 4, 0, 2);
        AddCell(header, 0, HeaderText("Name"));
        AddCell(header, 1, HeaderText("Foundry User ID"));
        AddCell(header, 2, HeaderText("API Key"));
        AddCell(header, 3, HeaderText("Write"));
        AddCell(header, 4, HeaderText(""));
        EnvPanel.Children.Add(header);

        _playerRowsPanel = new StackPanel();
        EnvPanel.Children.Add(_playerRowsPanel);

        foreach (var p in ParsePlayers(jsonVal))
            AddPlayerRow(p.name, p.userId, p.key, p.write);

        var add = new UiButton { Content = "＋ Add player", Margin = new Thickness(0, 6, 0, 0) };
        add.Click += (_, _) => { AddPlayerRow("", "", "", true); MarkDirty(); };
        EnvPanel.Children.Add(add);
    }

    private void AddPlayerRow(string name, string userId, string key, bool write)
    {
        var g = MakePlayerGrid();
        g.Margin = new Thickness(0, 2, 0, 2);

        var nameBox = new UiTextBox { Text = name };
        var userBox = new UiTextBox { Text = userId };
        var keyBox = new UiPasswordBox { Password = key };
        var writeBox = new CheckBox
        {
            IsChecked = write,
            VerticalAlignment = VerticalAlignment.Center,
            HorizontalAlignment = HorizontalAlignment.Center,
        };
        var del = new UiButton { Content = "✕", Padding = new Thickness(6, 0, 6, 0) };

        nameBox.TextChanged += (_, _) => MarkDirty();
        userBox.TextChanged += (_, _) => MarkDirty();
        keyBox.PasswordChanged += (_, _) => MarkDirty();
        writeBox.Checked += (_, _) => MarkDirty();
        writeBox.Unchecked += (_, _) => MarkDirty();

        var row = new PlayerRow { Container = g, Name = nameBox, UserId = userBox, Key = keyBox, Write = writeBox };
        del.Click += (_, _) =>
        {
            _playerRowsPanel?.Children.Remove(g);
            _playerRows.Remove(row);
            MarkDirty();
        };

        AddCell(g, 0, nameBox);
        AddCell(g, 1, userBox);
        AddCell(g, 2, keyBox);
        AddCell(g, 3, writeBox);
        AddCell(g, 4, del);

        _playerRows.Add(row);
        _playerRowsPanel?.Children.Add(g);
    }

    private static Grid MakePlayerGrid()
    {
        var g = new Grid();
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });    // Name
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.2, GridUnitType.Star) });  // User ID
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.6, GridUnitType.Star) });  // Key
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(52) });                       // Write
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(34) });                       // Remove
        return g;
    }

    private static TextBlock HeaderText(string t) =>
        new() { Text = t, FontWeight = FontWeights.SemiBold, Opacity = 0.8, Margin = new Thickness(2, 0, 2, 0) };

    private static void AddCell(Grid g, int col, FrameworkElement el)
    {
        el.Margin = new Thickness(2, 0, 2, 0);
        Grid.SetColumn(el, col);
        g.Children.Add(el);
    }

    private static IEnumerable<(string name, string userId, string key, bool write)> ParsePlayers(string json)
    {
        var result = new List<(string, string, string, bool)>();
        if (string.IsNullOrWhiteSpace(json)) return result;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return result;
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                if (el.ValueKind != JsonValueKind.Object) continue;
                string Get(string k) =>
                    el.TryGetProperty(k, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? "" : "";
                var write = el.TryGetProperty("write", out var w) &&
                            (w.ValueKind == JsonValueKind.True ||
                             (w.ValueKind == JsonValueKind.String && bool.TryParse(w.GetString(), out var b) && b));
                result.Add((Get("name"), Get("userId"), Get("key"), write));
            }
        }
        catch { /* malformed JSON: fall back to an empty table rather than crash */ }
        return result;
    }

    private string SerializePlayers()
    {
        var list = new List<Dictionary<string, object>>();
        foreach (var r in _playerRows)
        {
            var name = (r.Name.Text ?? "").Trim();
            var uid = (r.UserId.Text ?? "").Trim();
            var key = r.Key.Password ?? "";
            if (name.Length == 0 && uid.Length == 0 && key.Length == 0) continue; // drop empty rows
            list.Add(new Dictionary<string, object>
            {
                ["key"] = key,
                ["userId"] = uid,
                ["name"] = name,
                ["write"] = r.Write.IsChecked == true,
            });
        }
        return JsonSerializer.Serialize(list);
    }

    // ---------- Save / dirty / close ----------

    private void MarkDirty()
    {
        if (!_loaded) return;
        _dirty = true;
        UnsavedText.Visibility = Visibility.Visible;
        SaveBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Caution;
    }

    private Dictionary<string, string> ReadForm()
    {
        var d = new Dictionary<string, string>();
        foreach (var kv in _fields)
            d[kv.Key] = kv.Value switch { UiPasswordBox p => p.Password, UiTextBox t => t.Text, _ => "" };
        if (_hasPlayerTable)
            d[PlayerKeysField] = SerializePlayers();
        return d;
    }

    private void DoSave()
    {
        if (_app == null) return;
        var vals = ReadForm();
        Config.Env[_app.Key] = vals;
        Config.Save();
        var fields = EnvFile.ParseExample(ExamplePath);
        if (fields.Count > 0) EnvFile.WriteEnv(EnvPath, fields, vals);
        _dirty = false;
        UnsavedText.Visibility = Visibility.Collapsed;
        SaveBtn.Appearance = Wpf.Ui.Controls.ControlAppearance.Primary;
    }

    private void Save_Click(object sender, RoutedEventArgs e) => DoSave();

    private void Close_Click(object sender, RoutedEventArgs e)
    {
        if (_dirty)
        {
            var r = MessageBox.Show(
                "You have unsaved changes. Save before closing?",
                "Unsaved changes", MessageBoxButton.YesNoCancel, MessageBoxImage.Warning);
            if (r == MessageBoxResult.Cancel) return;
            if (r == MessageBoxResult.Yes) DoSave();
        }
        CloseRequested?.Invoke();
    }
}
