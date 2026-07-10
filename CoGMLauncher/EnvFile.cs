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

    public static void WriteEnv(string envPath, List<EnvField> fields, Dictionary<string, string> values)
    {
        var lines = fields.Select(f =>
            $"{f.Key}={(values.TryGetValue(f.Key, out var v) && !string.IsNullOrEmpty(v) ? v : f.Default)}");
        File.WriteAllText(envPath, string.Join("\n", lines) + "\n");
    }

    public static bool IsSecret(string key) =>
        key.Contains("KEY", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("TOKEN", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("PASSWORD", StringComparison.OrdinalIgnoreCase) ||
        key.Contains("SECRET", StringComparison.OrdinalIgnoreCase);
}
