using System.Diagnostics;
using System.IO;

namespace CoGMLauncher;

public enum ToolStatus { Stopped, Running, Error }

/// <summary>Runs a Node tool (node src/index.js) as an in-app child process with
/// captured stdout/stderr. No shell, no extra windows.</summary>
public class ToolRunner
{
    public string Name { get; }
    public string? Folder { get; set; }
    public string NodePath { get; set; } = "node";

    private Process? _proc;
    public ToolStatus Status { get; private set; } = ToolStatus.Stopped;

    public event Action<string>? Output;
    public event Action<ToolStatus>? StatusChanged;

    public ToolRunner(string name) { Name = name; }

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(Folder) && File.Exists(Path.Combine(Folder!, "package.json"));

    public bool IsRunning => _proc is { HasExited: false };

    public void Start()
    {
        if (IsRunning) return;
        if (!IsConfigured) { Emit("[launcher] Folder not set or missing package.json — set it on the Main tab."); return; }

        var psi = new ProcessStartInfo
        {
            FileName = NodePath,
            Arguments = "src/index.js",
            WorkingDirectory = Folder,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        _proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        _proc.OutputDataReceived += (_, e) => { if (e.Data != null) Emit(e.Data); };
        _proc.ErrorDataReceived += (_, e) => { if (e.Data != null) Emit(e.Data); };
        _proc.Exited += (_, _) =>
        {
            var code = TryGetExitCode();
            Emit($"[launcher] {Name} exited (code {code}).");
            _proc = null;
            SetStatus(ToolStatus.Stopped);
        };

        try
        {
            _proc.Start();
            _proc.BeginOutputReadLine();
            _proc.BeginErrorReadLine();
            SetStatus(ToolStatus.Running);
            Emit($"[launcher] Started {Name} (node {psi.Arguments} in {Folder}).");
        }
        catch (Exception ex)
        {
            Emit($"[launcher] Failed to start {Name}: {ex.Message}");
            Emit("[launcher] Is Node on PATH? Set a full node.exe path in Settings if not.");
            _proc = null;
            SetStatus(ToolStatus.Error);
        }
    }

    public void Stop()
    {
        if (_proc == null) return;
        try { _proc.Kill(entireProcessTree: true); } catch { }
        _proc = null;
        SetStatus(ToolStatus.Stopped);
        Emit($"[launcher] Stopped {Name}.");
    }

    private int TryGetExitCode() { try { return _proc?.ExitCode ?? -1; } catch { return -1; } }
    private void Emit(string line) => Output?.Invoke(line);
    private void SetStatus(ToolStatus s) { Status = s; StatusChanged?.Invoke(s); }
}
