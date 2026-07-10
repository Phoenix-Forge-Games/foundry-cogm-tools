using System.Diagnostics;
using System.IO;

namespace CoGMLauncher;

public static class GitService
{
    public static bool IsCloned(string dir) => Directory.Exists(Path.Combine(dir, ".git"));

    private static string AuthUrl(string url, string pat)
    {
        if (string.IsNullOrWhiteSpace(pat) || !url.StartsWith("https://")) return url;
        return "https://" + pat + "@" + url.Substring("https://".Length);
    }

    private static async Task<int> Run(string args, string? cwd, Action<string> log)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "git", Arguments = args,
            RedirectStandardOutput = true, RedirectStandardError = true,
            UseShellExecute = false, CreateNoWindow = true,
        };
        if (cwd != null) psi.WorkingDirectory = cwd;
        using var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
        p.OutputDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
        p.ErrorDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
        p.Start();
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        await p.WaitForExitAsync();
        return p.ExitCode;
    }

    /// <summary>Clone the repo if absent, else pull. Returns true on success.</summary>
    public static async Task<bool> CloneOrPull(string repoUrl, string dir, string pat, Action<string> log)
    {
        try
        {
            if (IsCloned(dir))
            {
                log("[git] Updating (git pull)…");
                return await Run("pull --ff-only", dir, log) == 0;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(dir)!);
            log("[git] Cloning repository…");
            return await Run($"clone {AuthUrl(repoUrl, pat)} \"{dir}\"", null, log) == 0;
        }
        catch (Exception ex)
        {
            log("[git] ERROR: " + ex.Message + " (is git installed and on PATH?)");
            return false;
        }
    }
}
