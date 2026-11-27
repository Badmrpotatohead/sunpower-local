using System.Text.Json;

namespace SunpathWidget;

internal static class Constants
{
    public const string WidgetDefinitionId = "SunpathSolarWidget";
    public const string WidgetDisplayName = "Sunpath Solar";
    public const string WidgetDescription = "Live solar production and home energy usage";
    public const string ProviderClsid = "4E936FA9-757E-4961-A1C8-A69D2E88AE77";

    // Where the SunPower Local server is. In order of preference:
    //   1. the SUNPOWER_LOCAL_URL environment variable (user or system)
    //   2. "serverUrl" in %USERPROFILE%\.sunpower-local\widget-settings.json
    //   3. http://127.0.0.1:3457
    // Read on every refresh, so a change takes effect within a minute.
    public const string DefaultServerUrl = "http://127.0.0.1:3457";

    public static string SettingsFilePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        ".sunpower-local",
        "widget-settings.json");

    public static Uri ServerBase
    {
        get
        {
            var raw = Environment.GetEnvironmentVariable("SUNPOWER_LOCAL_URL", EnvironmentVariableTarget.Process)
                      ?? Environment.GetEnvironmentVariable("SUNPOWER_LOCAL_URL", EnvironmentVariableTarget.User)
                      ?? ReadSettingsUrl()
                      ?? DefaultServerUrl;
            return Uri.TryCreate(raw.Trim().TrimEnd('/') + "/", UriKind.Absolute, out var uri)
                ? uri
                : new Uri(DefaultServerUrl + "/");
        }
    }

    public static Uri LiveEndpoint => new(ServerBase, "api/live");
    public static Uri WeatherEndpoint => new(ServerBase, "api/weather");

    private static string? ReadSettingsUrl()
    {
        try
        {
            if (!File.Exists(SettingsFilePath))
            {
                return null;
            }

            using var doc = JsonDocument.Parse(File.ReadAllText(SettingsFilePath));
            return doc.RootElement.TryGetProperty("serverUrl", out var value) &&
                   value.ValueKind == JsonValueKind.String &&
                   !string.IsNullOrWhiteSpace(value.GetString())
                ? value.GetString()
                : null;
        }
        catch
        {
            return null;
        }
    }
}
