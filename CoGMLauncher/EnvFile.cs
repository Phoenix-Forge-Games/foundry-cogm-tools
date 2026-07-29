using System.IO;

namespace CoGMLauncher;

public record EnvField(string Key, string Default, string Comment);

public static class EnvFile
{
    /// <summary>Parse a .env.example into ordered key fields (with the preceding comment as a hint).</summary>
    public static List<EnvField> ParseExample(string examplePath)
    {
        var fields = new List<EnvField>();
        if (!File.Exists(examplePath)) return fields;
        string comment = "";
        foreach (var raw in File.ReadAllLines(examplePath))
        {
            var line = raw.Trim();
            if (line.Length == 0) { comment = ""; continue; }
            if (line.StartsWith("#")) { comment = line.TrimStart('#').Trim(); continue; }
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;
            fields.Add(new EnvField(line[..eq].Trim(), line[(eq + 1)..].Trim(), comment));
            comment = "";
        }
        return fields;
    }

    public static Dictionary<string, string> ReadEnv(string envPath)
    {
        var d = new Dictionary<string, string>();
        if (!File.Exists(envPath)) return d;
        foreach (var raw in File.ReadAllLines(envPath))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;
            d[line[..eq].Trim()] = line[(eq + 1)..];
        }
        return d;
    }

    // Write the .env in .env.example field order, MERGING over whatever is already on
    // disk so nothing is silently lost:
    //   - a non-empty incoming value (settings form / launcher config) wins;
    //   - otherwise the existing on-disk value is KEPT (never clobbered with a default);
    //   - otherwise the .env.example default is used.
    // Any keys already present in the .env that aren't part of the schema (hand-added or
    // legacy/migration vars such as WORLDSTATE_PATH) are preserved at the end rather than
    // being dropped.
    public static void WriteEnv(string envPath, List<EnvField> fields, Dictionary<string, string> values)
    {
        var existing = ReadEnv(envPath);
        string Resolve(EnvField f)
        {
            if (values.TryGetValue(f.Key, out var v) && !string.IsNullOrEmpty(v)) return v;
            if (existing.TryGetValue(f.Key, out var e) && !string.IsNullOrEmpty(e)) return e;
            return f.Default;
        }
        var lines = fields.Select(f => $"{f.Key}={Resolve(f)}").ToList();

        var known = new HashSet<string>(fields.Select(f => f.Key), StringComparer.OrdinalIgnoreCase);
        var extra = existing.Where(kv => !known.Contains(kv.Key)).ToList();
        if (extra.Count > 0)
        {
            lines.Add("");
            lines.Add("# --- Preserved custom keys (not in .env.example) ---");
            lines.AddRange(extra.Select(kv => $"{kv.Key}={kv.Value}"));
        }
        File.WriteAllText(envPath, string.Join("\n", lines) + "\n");
    }

    public static bool IsSecret(string key) =>
        key.Contains("KEY", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("TOKEN", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("PASSWORD", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("SECRET", StringComparison.OrdinalIgnoreCase);
}
