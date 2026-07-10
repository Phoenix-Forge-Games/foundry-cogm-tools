using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Net.Http.Headers;

namespace CoGMLauncher;

public static class GitService
{
    public static bool IsInstalled(string dir) =>
        Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length > 0;

    private static string AuthUrl(string url, string pat) =>
        string.IsNullOrWhiteSpace(pat) || !url.StartsWith("https://")
            ? url
            : "https://" + pat + "@" + url.Substring("https://".Length);

    private static async Task<bool> GitAvailable()
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo
            { FileName = "git", Arguments = "--version", UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true });
            if (p == null) return false;
            await p.WaitForExitAsync();
            return p.ExitCode == 0;
        }
        catch { return false; }
    }

    /// <summary>Acquire or update the repo. Uses git if available (clean pulls),
    /// otherwise downloads via the GitHub API (no git needed).</summary>
    public static async Task<bool> Acquire(LauncherConfig c, string dir, Action<string> log)
    {
        if (await GitAvailable())
        {
            log("[install] git found — using clone/pull.");
            return await GitCloneOrPull(c.RepoUrl, dir, c.GitHubPat, log);
        }
        log("[install] git not found — downloading via GitHub API instead.");
        return await DownloadZip(c, dir, log);
    }

    private static async Task<int> RunGit(string args, string? cwd, Action<string> log)
    {
        var psi = new ProcessStartInfo
        { FileName = "git", Arguments = args, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
        if (cwd != null) psi.WorkingDirectory = cwd;
        using var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
        p.OutputDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
        p.ErrorDataReceived += (_, e) => { if (e.Data != null) log(e.Data); };
        p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
        await p.WaitForExitAsync();
        return p.ExitCode;
    }

    private static async Task<bool> GitCloneOrPull(string repoUrl, string dir, string pat, Action<string> log)
    {
        try
        {
            if (Directory.Exists(Path.Combine(dir, ".git")))
            {
                log("[install] Updating (git pull)…");
                return await RunGit("pull --ff-only", dir, log) == 0;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(dir)!);
            log("[install] Cloning repository…");
            return await RunGit($"clone {AuthUrl(repoUrl, pat)} \"{dir}\"", null, log) == 0;
        }
        catch (Exception ex) { log("[install] git ERROR: " + ex.Message); return false; }
    }

    private static async Task<bool> DownloadZip(LauncherConfig c, string dir, Action<string> log)
    {
        try
        {
            using var h = new HttpClient();
            h.DefaultRequestHeaders.UserAgent.ParseAdd("CoGMLauncher");
            h.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
            if (!string.IsNullOrWhiteSpace(c.GitHubPat))
                h.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", c.GitHubPat);

            log("[install] Downloading repository archive…");
            var bytes = await h.GetByteArrayAsync($"https://api.github.com/repos/{c.GitHubOwner}/{c.GitHubRepo}/zipball");

            var tmp = Path.Combine(Path.GetTempPath(), "cogm-repo-dl");
            if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
            Directory.CreateDirectory(tmp);
            var zip = Path.Combine(tmp, "repo.zip");
            await File.WriteAllBytesAsync(zip, bytes);
            var ex = Path.Combine(tmp, "x");
            ZipFile.ExtractToDirectory(zip, ex);

            var inner = Directory.GetDirectories(ex).FirstOrDefault();
            if (inner == null) { log("[install] archive was empty."); return false; }

            Directory.CreateDirectory(dir);
            log("[install] Extracting (existing .env / node_modules preserved)…");
            CopyOver(inner, dir);
            log("[install] Download complete.");
            return true;
        }
        catch (Exception ex) { log("[install] ERROR: " + ex.Message + " (check the GitHub token)"); return false; }
    }

    // Copy source tree over dest, overwriting files but leaving extra dest files
    // (so launcher-written .env and node_modules survive updates).
    private static void CopyOver(string src, string dst)
    {
        foreach (var d in Directory.GetDirectories(src, "*", SearchOption.AllDirectories))
            Directory.CreateDirectory(dst + d.Substring(src.Length));
        foreach (var f in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
            File.Copy(f, dst + f.Substring(src.Length), true);
    }
}
