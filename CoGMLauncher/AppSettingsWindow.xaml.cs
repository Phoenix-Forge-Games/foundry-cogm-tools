using System.ComponentModel;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using UiTextBox = Wpf.Ui.Controls.TextBox;
using UiPasswordBox = Wpf.Ui.Controls.PasswordBox;

namespace CoGMLauncher;

/// <summary>Popout env-key editor for one tool. Dirty-tracked, with an
/// unsaved-changes guard on close. Writes both the launcher config and the
/// tool's .env.</summary>
public partial class AppSettingsWindow : Wpf.Ui.Controls.FluentWindow
{
    private readonly AppDef _app;
    private readonly Dictionary<string, FrameworkElement> _fields = new();
    private bool _loaded;
    private bool _dirty;
    private static LauncherConfig Config => AppState.Config;

    public AppSettingsWindow(AppDef app)
    {
        _app = app;
        InitializeComponent();
        Title = $"{app.Display} — Settings & Keys";
        TitleBarCtl.Title = Title;
        BuildForm();
        _loaded = true;
    }

    private string ExamplePath => Path.Combine(Config.WorkingDir(_app), ".env.example");
    private string EnvPath => Path.Combine(Config.WorkingDir(_app), ".env");

    private void BuildForm()
    {
        EnvPanel.Children.Clear();
        _fields.Clear();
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
        var existing = EnvFile.ReadEnv(EnvPath);
        var saved = Config.Env.TryGetValue(_app.Key, out var s) ? s : new();
        foreach (var f in fields)
        {
            EnvPanel.Children.Add(new TextBlock
            {
                Text = f.Key + (string.IsNullOrEmpty(f.Comment) ? "" : "   —   " + f.Comment),
                Margin = new Thickness(0, 10, 0, 2), Opacity = 0.85, TextWrapping = TextWrapping.Wrap,
            });
            var val = saved.TryGetValue(f.Key, out var sv) && !string.IsNullOrEmpty(sv) ? sv
                    : existing.TryGetValue(f.Key, out var ev) ? ev : f.Default;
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
        return d;
    }

    private void DoSave()
    {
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
    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    protected override void OnClosing(CancelEventArgs e)
    {
        if (_dirty)
        {
            var r = MessageBox.Show(
                "You have unsaved changes. Save before closing?",
                "Unsaved changes", MessageBoxButton.YesNoCancel, MessageBoxImage.Warning);
            if (r == MessageBoxResult.Cancel) { e.Cancel = true; return; }
            if (r == MessageBoxResult.Yes) DoSave();
        }
        base.OnClosing(e);
    }
}
