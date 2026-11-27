using System.Text.Json;

namespace SunpathWidget;

internal static class WidgetCard
{
    public static string TemplateJson { get; } = """
    {
      "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
      "type": "AdaptiveCard",
      "version": "1.5",
      "body": [
        {
          "type": "TextBlock",
          "text": "${title}",
          "weight": "Bolder",
          "size": "Medium",
          "wrap": true
        },
        {
          "type": "TextBlock",
          "text": "${status}",
          "isSubtle": true,
          "spacing": "Small",
          "wrap": true
        },
        {
          "type": "ColumnSet",
          "spacing": "Medium",
          "columns": [
            {
              "type": "Column",
              "width": "stretch",
              "items": [
                { "type": "Image", "url": "${solarIcon}", "size": "Small", "horizontalAlignment": "Center", "altText": "${solarAlt}" },
                { "type": "TextBlock", "text": "Solar", "horizontalAlignment": "Center", "color": "Warning", "isSubtle": true },
                { "type": "TextBlock", "text": "${solarKw}", "horizontalAlignment": "Center", "weight": "Bolder", "wrap": true }
              ]
            },
            {
              "type": "Column",
              "width": "stretch",
              "items": [
                { "type": "Image", "url": "${homeIcon}", "size": "Small", "horizontalAlignment": "Center", "altText": "Home load" },
                { "type": "TextBlock", "text": "Home", "horizontalAlignment": "Center", "color": "Accent", "isSubtle": true },
                { "type": "TextBlock", "text": "${homeKw}", "horizontalAlignment": "Center", "weight": "Bolder", "wrap": true }
              ]
            },
            {
              "type": "Column",
              "width": "stretch",
              "items": [
                { "type": "Image", "url": "${gridIcon}", "size": "Small", "horizontalAlignment": "Center", "altText": "Grid flow" },
                { "type": "TextBlock", "text": "${gridLabel}", "horizontalAlignment": "Center", "color": "${gridColor}", "isSubtle": true },
                { "type": "TextBlock", "text": "${gridKw}", "horizontalAlignment": "Center", "weight": "Bolder", "wrap": true }
              ]
            }
          ]
        },
        {
          "type": "ColumnSet",
          "spacing": "Medium",
          "columns": [
            { "type": "Column", "width": "stretch", "items": [ { "type": "TextBlock", "text": "${weather}", "isSubtle": true, "wrap": true } ] },
            { "type": "Column", "width": "auto", "items": [ { "type": "TextBlock", "text": "${updated}", "isSubtle": true, "horizontalAlignment": "Right", "wrap": true } ] }
          ]
        }
      ],
      "actions": [
        {
          "type": "Action.Execute",
          "title": "Refresh",
          "verb": "refresh"
        }
      ]
    }
    """;

    public static string BuildDataJson(SolarSnapshot snapshot, DateTimeOffset now)
    {
        var reading = snapshot.Reading;
        var weather = snapshot.Weather;
        var isNight = snapshot.Kind == SolarSnapshotKind.Night;
        var gridImporting = reading?.NetPowerKw > 0;
        var gridExporting = reading?.NetPowerKw < 0;

        var status = snapshot.Kind switch
        {
            SolarSnapshotKind.Live => $"{snapshot.GridDirection} {(Math.Abs(reading!.NetPowerKw)):0.0} kW",
            SolarSnapshotKind.Waiting => "Waiting for first reading...",
            SolarSnapshotKind.Offline => "Can't reach the SunPower Local server — is it running, and is the loopback exemption set?",
            SolarSnapshotKind.Night => $"Solar offline · Home: {reading!.HomePowerKw:0.0} kW · Grid: {Math.Abs(reading.NetPowerKw):0.0} kW",
            _ => "Waiting for first reading..."
        };

        var data = new Dictionary<string, object?>
        {
            ["title"] = Constants.WidgetDisplayName,
            ["status"] = status,
            ["solarIcon"] = isNight ? MoonIcon : SunIcon,
            ["solarAlt"] = isNight ? "Solar offline at night" : "Solar production",
            ["homeIcon"] = HomeIcon,
            ["gridIcon"] = gridExporting ? ExportIcon : GridIcon,
            ["solarKw"] = reading is null ? "--" : $"{reading.SolarPowerKw:0.0} kW",
            ["homeKw"] = reading is null ? "--" : $"{reading.HomePowerKw:0.0} kW",
            ["gridKw"] = reading is null ? "--" : $"{Math.Abs(reading.NetPowerKw):0.0} kW",
            ["gridLabel"] = reading is null ? "Grid" : snapshot.GridDirection,
            ["gridColor"] = gridExporting ? "Good" : gridImporting ? "Default" : "Light",
            ["weather"] = FormatWeather(weather),
            ["updated"] = now.ToLocalTime().ToString("h:mm tt")
        };

        return JsonSerializer.Serialize(data);
    }

    private static string FormatWeather(WeatherResponse? weather)
    {
        if (weather is null)
        {
            return "Weather unavailable";
        }

        var condition = string.IsNullOrWhiteSpace(weather.Condition) ? "Weather" : weather.Condition.Trim();
        return weather.TemperatureF is double temp
            ? $"{condition} · {temp:0}°F"
            : condition;
    }

    private static string SvgData(string svg) => "data:image/svg+xml;utf8," + Uri.EscapeDataString(svg);

    private static readonly string SunIcon = SvgData("""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="13" fill="#f59e0b"/><g stroke="#f59e0b" stroke-width="5" stroke-linecap="round"><path d="M32 5v8M32 51v8M5 32h8M51 32h8M13 13l6 6M45 45l6 6M51 13l-6 6M19 45l-6 6"/></g></svg>""");
    private static readonly string MoonIcon = SvgData("""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M43 50A24 24 0 0 1 27 7a21 21 0 1 0 16 43z" fill="#94a3b8"/></svg>""");
    private static readonly string HomeIcon = SvgData("""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M10 30 32 12l22 18v24H39V39H25v15H10z" fill="#14b8a6"/></svg>""");
    private static readonly string GridIcon = SvgData("""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M18 8h28l8 48H10z" fill="none" stroke="#64748b" stroke-width="5" stroke-linejoin="round"/><path d="M24 8v48M40 8v48M14 32h36" stroke="#64748b" stroke-width="5"/></svg>""");
    private static readonly string ExportIcon = SvgData("""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M18 8h28l8 48H10z" fill="none" stroke="#22c55e" stroke-width="5" stroke-linejoin="round"/><path d="M22 36h19M34 27l9 9-9 9" fill="none" stroke="#22c55e" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>""");
}

