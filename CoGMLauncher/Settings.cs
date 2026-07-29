using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace CoGMLauncher;

/// <summary>Definition of a managed tool (a subfolder within the monorepo).</summary>
public class AppDef
{
    public string Key { get; }
    public string Display { get; }
    public string Subpath { get; }
    private AppDef(string key, string display, string subpath) { Key = key; Display = display; Subpath = subpath; }

    public static readonly AppDef Bridge = new("bridge", "Foundry Bridge", "foundry-claude-bridge");
    public static readonly AppDef Recorder = new("recorder", "Session Recorder", "session-recorder");
    public static readonly AppDef[] All = { Bridge, Recorder };
}

public class LauncherConfig
{
    // The public repository is hard-coded — not user-configurable. Getter-only +
    // [JsonIgnore] so a stale config.json can't point the launcher elsewhere.
    [JsonIgnore] public string RepoUrl => "https://github.com/Phoenix-Forge-Games/foundry-cogm-tools.git";
    [JsonIgnore] public string GitHubOwner => "Phoenix-Forge-Games";
    [JsonIgnore] public string GitHubRepo => "foundry-cogm-tools";

    // Optional GitHub token. Only needed while the repo is PRIVATE; leave blank once
    // it's public — clone/pull and update all work unauthenticated on a public repo.
    public string GitHubPat { get; set; } = "";
    public string NodePath { get; set; } = "node";

    /// <summary>Where the monorepo is cloned. Each app lives in a subfolder here.</summary>
    public string ReposDir { get; set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FoundryCoGM", "repo");

    /// <summary>Where per-run, timestamped tool logs are written.</summary>
    public string LogsDir { get; set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FoundryCoGM", "logs");

    /// <summary>Per-app env values: appKey -> (KEY -> value).</summary>
    public Dictionary<string, Dictionary<string, string>> Env { get; set; } = new();

    public string WorkingDir(AppDef a) => Path.Combine(ReposDir, a.Subpath);

    private static string Dir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CoGMLauncher");
    private static string FilePath => Path.Combine(Dir, "config.json");

    public static LauncherConfig Load()
    {
        try { return JsonSerializer.Deserialize<LauncherConfig>(File.ReadAllText(FilePath)) ?? new(); }
        catch { return new(); }
    }
    public void Save()
    {
        Directory.CreateDirectory(Dir);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
    }
}

public static class AppState
{
    public static LauncherConfig Config = LauncherConfig.Load();
    public static readonly Dictionary<string, ToolRunner> Runners = new()
    {
        [AppDef.Bridge.Key] = new ToolRunner(AppDef.Bridge.Display),
        [AppDef.Recorder.Key] = new ToolRunner(AppDef.Recorder.Display),
    };
}
