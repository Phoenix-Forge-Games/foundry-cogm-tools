using System.IO;
using System.Text.Json;

namespace CoGMLauncher;

public class Settings
{
    public string? BridgePath { get; set; }
    public string? RecorderPath { get; set; }
    public string NodePath { get; set; } = "node";
    public bool AutoStartBridge { get; set; }
    public bool AutoStartRecorder { get; set; }

    private static string Dir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CoGMLauncher");
    private static string FilePath => Path.Combine(Dir, "settings.json");

    public static Settings Load()
    {
        try { return JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new Settings(); }
        catch { return new Settings(); }
    }

    public void Save()
    {
        Directory.CreateDirectory(Dir);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
    }
}
