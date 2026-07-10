using System.Diagnostics;
using System.IO;

namespace CoGMLauncher;

public enum ToolStatus { Stopped, Running, Error }

/// <summary>Runs a Node tool (node src/index.js) as an in-app child process with
/// captured stdout/stderr. No shell, no extra windows. Every run also streams to
/// a timestamped log file so errors survive after the console is cleared.</summary>
public class ToolRunner
{
    public string Name { get; }
    public string? Folder { get; set; }
    public string NodePath { get; set; } = "node";
    public string? LogDir { get; set; }

    private Process? _proc;
    private StreamWriter? _log;
    public ToolStatus Status { get; private set; } = ToolStatus.Stopped;
    public string? CurrentLogPath { get; private set; }

    public event Action<string>? Output;
    public event Action<ToolStatus>? StatusChanged;

    public ToolRunner(string name) { Name = name; }

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(Folder) && File.Exists(Path.Combine(Folder!, "package.json"));

    public bool IsRunning => _proc is { HasExited: false };

    private string SafeName()
    {
        var safe = new string(Name.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).ToArray());
        return safe.Replace(' ', '-');
    }

    /// <summary>Newest log for this tool — the live one if running, else the most recent on disk.</summary>
    public string? LatestLogPath()
    {
        if (CurrentLogPath != null && File.Exists(CurrentLogPath)) return CurrentLogPath;
        if (string.IsNullOrWhiteSpace(LogDir) || !Directory.Exists(LogDir)) return null;
        return new DirectoryInfo(LogDir).GetFiles(SafeName() + "-*.log")
            .OrderByDescending(f => f.LastWriteTime).FirstOrDefault()?.FullName;
    }

    private void OpenLog()
    {
        try
        {
            if (string.IsNullOrWhiteSpace(LogDir)) return;
            Directory.CreateDirectory(LogDir);
            var stamp = DateTime.Now.ToString("yyyy-MM-dd_HH-mm-ss");
            CurrentLogPath = Path.Combine(LogDir, $"{SafeName()}-{stamp}.log");
            _log = new StreamWriter(CurrentLogPath, append: true) { AutoFlush = true };
            _log.WriteLine($"===== {Name} session started {DateTime.Now:yyyy-MM-dd HH:mm:ss} =====");
        }
        catch { _log = null; }
    }

    private void CloseLog()
    {
        try { _log?.Flush(); _log?.Dispose(); } catch { }
        _log = null;
    }

    public void Start()
    {
        if (IsRunning) return;
        if (!IsConfigured) { Emit("[launcher] Folder not set or missing package.json — install it on the Control tab."); return; }

        OpenLog();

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
        _proc.ErrorDataReceived += (_, e) => { if (e.Data != null) Emit("[stderr] " + e.Data); };
        _proc.Exited += (_, _) =>
        {
            var code = TryGetExitCode();
            Emit($"[launcher] {Name} exited (code {code}).");
            CloseLog();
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
            CloseLog();
            _proc = null;
            SetStatus(ToolStatus.Error);
        }
    }

    public void Stop()
    {
        if (_proc == null) return;
        try { _proc.Kill(entireProcessTree: true); } catch { }
        Emit($"[launcher] Stopped {Name}.");
        CloseLog();
        _proc = null;
        SetStatus(ToolStatus.Stopped);
    }

    private int TryGetExitCode() { try { return _proc?.ExitCode ?? -1; } catch { return -1; } }

    private void Emit(string line)
    {
        try { _log?.WriteLine($"{DateTime.Now:HH:mm:ss}  {line}"); } catch { }
        Output?.Invoke(line);
    }

    private void SetStatus(ToolStatus s) { Status = s; StatusChanged?.Invoke(s); }
}
