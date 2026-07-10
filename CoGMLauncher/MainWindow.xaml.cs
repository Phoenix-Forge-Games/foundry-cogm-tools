using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;

namespace CoGMLauncher;

public partial class MainWindow : Window
{
    private readonly Settings _settings;
    private readonly ToolRunner _bridge = new("Bridge");
    private readonly ToolRunner _recorder = new("Recorder");

    public MainWindow()
    {
        InitializeComponent();
        _settings = Settings.Load();

        _bridge.Folder = _settings.BridgePath;
        _recorder.Folder = _settings.RecorderPath;
        _bridge.NodePath = _recorder.NodePath = _settings.NodePath;
        NodePathBox.Text = _settings.NodePath;

        WireTool(_bridge, BridgeConsole, BridgeDot, BridgeStatus, BridgePath, BridgeStart, BridgeStop);
        WireTool(_recorder, RecorderConsole, RecorderDot, RecorderStatus, RecorderPath, RecorderStart, RecorderStop);

        RefreshTool(_bridge, BridgeDot, BridgeStatus, BridgePath, BridgeStart, BridgeStop);
        RefreshTool(_recorder, RecorderDot, RecorderStatus, RecorderPath, RecorderStart, RecorderStop);

        Closing += (_, _) => { _bridge.Stop(); _recorder.Stop(); };
    }

    private void WireTool(ToolRunner tool, TextBox console, System.Windows.Shapes.Ellipse dot,
        TextBlock statusText, TextBlock pathText, Button start, Button stop)
    {
        tool.Output += line => Dispatcher.Invoke(() =>
        {
            console.AppendText(line + Environment.NewLine);
            console.ScrollToEnd();
        });
        tool.StatusChanged += _ => Dispatcher.Invoke(() =>
            RefreshTool(tool, dot, statusText, pathText, start, stop));
    }

    private void RefreshTool(ToolRunner tool, System.Windows.Shapes.Ellipse dot,
        TextBlock statusText, TextBlock pathText, Button start, Button stop)
    {
        pathText.Text = string.IsNullOrWhiteSpace(tool.Folder) ? "(folder not set)" : tool.Folder;
        pathText.Foreground = (Brush)FindResource(tool.IsConfigured ? "Fg" : "FgMuted");

        (Brush brush, string text) = tool.Status switch
        {
            ToolStatus.Running => ((Brush)FindResource("Ok"), "Running"),
            ToolStatus.Error => ((Brush)FindResource("Err"), "Error"),
            _ => ((Brush)FindResource("Idle"), "Stopped"),
        };
        dot.Fill = brush;
        statusText.Text = text;

        start.IsEnabled = tool.IsConfigured && tool.Status != ToolStatus.Running;
        stop.IsEnabled = tool.Status == ToolStatus.Running;
    }

    private string? PickFolder(string title)
    {
        var dlg = new OpenFolderDialog { Title = title };
        return dlg.ShowDialog() == true ? dlg.FolderName : null;
    }

    // ----- Bridge -----
    private void BridgeSelect_Click(object sender, RoutedEventArgs e)
    {
        var f = PickFolder("Select the Foundry bridge folder (contains package.json)");
        if (f == null) return;
        _bridge.Folder = _settings.BridgePath = f;
        _settings.Save();
        RefreshTool(_bridge, BridgeDot, BridgeStatus, BridgePath, BridgeStart, BridgeStop);
    }
    private void BridgeStart_Click(object sender, RoutedEventArgs e) => _bridge.Start();
    private void BridgeStop_Click(object sender, RoutedEventArgs e) => _bridge.Stop();

    // ----- Recorder -----
    private void RecorderSelect_Click(object sender, RoutedEventArgs e)
    {
        var f = PickFolder("Select the session-recorder folder (contains package.json)");
        if (f == null) return;
        _recorder.Folder = _settings.RecorderPath = f;
        _settings.Save();
        RefreshTool(_recorder, RecorderDot, RecorderStatus, RecorderPath, RecorderStart, RecorderStop);
    }
    private void RecorderStart_Click(object sender, RoutedEventArgs e) => _recorder.Start();
    private void RecorderStop_Click(object sender, RoutedEventArgs e) => _recorder.Stop();

    // ----- Settings / consoles -----
    private void NodePathBox_LostFocus(object sender, RoutedEventArgs e)
    {
        var v = string.IsNullOrWhiteSpace(NodePathBox.Text) ? "node" : NodePathBox.Text.Trim();
        _settings.NodePath = _bridge.NodePath = _recorder.NodePath = v;
        _settings.Save();
    }
    private void ClearBridge_Click(object sender, RoutedEventArgs e) => BridgeConsole.Clear();
    private void ClearRecorder_Click(object sender, RoutedEventArgs e) => RecorderConsole.Clear();
}
