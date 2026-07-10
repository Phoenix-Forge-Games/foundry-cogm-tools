using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text.Json;

namespace CoGMLauncher;

public static class UpdateService
{
    public static Version Current => Assembly.GetExecutingAssembly().GetName().Version ?? new Version(0, 0, 0, 0);

    private static HttpClient Http(string pat, bool binary = false)
    {
        var h = new HttpClient();
        h.DefaultRequestHeaders.UserAgent.ParseAdd("CoGMLauncher");
        h.DefaultRequestHeaders.Accept.ParseAdd(binary ? "application/octet-stream" : "application/vnd.github+json");
        if (!string.IsNullOrWhiteSpace(pat))
            h.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", pat);
        return h;
    }

    public static async Task<(string tag, string assetUrl)?> GetLatest(LauncherConfig c)
    {
        using var h = Http(c.GitHubPat);
        var json = await h.GetStringAsync($"https://api.github.com/repos/{c.GitHubOwner}/{c.GitHubRepo}/releases/latest");
        using var doc = JsonDocument.Parse(json);
        var tag = doc.RootElement.GetProperty("tag_name").GetString() ?? "";
        string assetUrl = "";
        foreach (var a in doc.RootElement.GetProperty("assets").EnumerateArray())
        {
            var name = a.GetProperty("name").GetString() ?? "";
            if (name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                assetUrl = a.GetProperty("url").GetString() ?? "";
                break;
            }
        }
        return (tag, assetUrl);
    }

    public static bool IsNewer(string tag) =>
        Version.TryParse(tag.TrimStart('v', 'V'), out var v) && v > Current;

    /// <summary>Download the release asset, then hand off to a helper that waits for
    /// this process to exit, swaps the exe, and relaunches. Exits the app.</summary>
    public static async Task DownloadAndApply((string tag, string assetUrl) rel, LauncherConfig c, Action<string> log)
    {
        using var h = Http(c.GitHubPat, binary: true);
        log($"[update] Downloading {rel.tag}…");
        var bytes = await h.GetByteArrayAsync(rel.assetUrl);

        var tmp = Path.Combine(Path.GetTempPath(), "cogm-update");
        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
        Directory.CreateDirectory(tmp);
        var zip = Path.Combine(tmp, "update.zip");
        await File.WriteAllBytesAsync(zip, bytes);
        ZipFile.ExtractToDirectory(zip, tmp, true);

        var newExe = Directory.GetFiles(tmp, "CoGMLauncher.exe", SearchOption.AllDirectories).FirstOrDefault();
        if (newExe == null) { log("[update] CoGMLauncher.exe not found in package."); return; }

        var curExe = Process.GetCurrentProcess().MainModule!.FileName;
        var pid = Environment.ProcessId;
        var bat = Path.Combine(tmp, "apply.cmd");
        File.WriteAllText(bat, $@"@echo off
:wait
tasklist /fi ""PID eq {pid}"" | find ""{pid}"" >nul && (timeout /t 1 >nul & goto wait)
copy /y ""{newExe}"" ""{curExe}"" >nul
start """" ""{curExe}""
");
        log("[update] Installing and relaunching…");
        Process.Start(new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = $"/c \"{bat}\"",
            UseShellExecute = true,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        });
        Environment.Exit(0);
    }
}
