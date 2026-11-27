using System.Net.Http.Json;
using System.Text.Json.Serialization;

namespace SunpathWidget;

internal sealed class SolarClient : IDisposable
{
    private readonly HttpClient _http = new()
    {
        Timeout = TimeSpan.FromSeconds(4)
    };

    public async Task<SolarSnapshot> FetchAsync(CancellationToken cancellationToken)
    {
        try
        {
            var live = await _http.GetFromJsonAsync<LiveResponse>(Constants.LiveEndpoint, cancellationToken);
            var weather = await TryFetchWeatherAsync(cancellationToken);

            if (live?.Ok != true)
            {
                return SolarSnapshot.Offline(weather);
            }

            if (live.Reading is null)
            {
                return SolarSnapshot.Waiting(weather);
            }

            var reading = live.Reading;
            var gridDirection = reading.NetPowerKw > 0
                ? "Importing"
                : reading.NetPowerKw < 0
                    ? "Exporting"
                    : "Neutral";

            return reading.SolarPowerKw == 0
                ? SolarSnapshot.Night(reading, gridDirection, weather)
                : SolarSnapshot.Live(reading, gridDirection, weather);
        }
        catch
        {
            return SolarSnapshot.Offline(null);
        }
    }

    private async Task<WeatherResponse?> TryFetchWeatherAsync(CancellationToken cancellationToken)
    {
        try
        {
            return await _http.GetFromJsonAsync<WeatherResponse>(Constants.WeatherEndpoint, cancellationToken);
        }
        catch
        {
            return null;
        }
    }

    public void Dispose()
    {
        _http.Dispose();
    }
}

internal sealed record LiveResponse(
    [property: JsonPropertyName("ok")] bool Ok,
    [property: JsonPropertyName("reading")] SolarReading? Reading);

internal sealed record SolarReading(
    [property: JsonPropertyName("pv_p")] double SolarPowerKw,
    [property: JsonPropertyName("site_load_p")] double HomePowerKw,
    [property: JsonPropertyName("net_p")] double NetPowerKw,
    [property: JsonPropertyName("pv_en")] double SolarEnergy,
    [property: JsonPropertyName("timestamp")] long Timestamp);

internal sealed record WeatherResponse(
    [property: JsonPropertyName("condition")] string? Condition,
    [property: JsonPropertyName("temp_f")] double? TemperatureF,
    [property: JsonPropertyName("sunrise")] string? Sunrise,
    [property: JsonPropertyName("sunset")] string? Sunset);

internal sealed record SolarSnapshot(
    SolarSnapshotKind Kind,
    SolarReading? Reading,
    string GridDirection,
    WeatherResponse? Weather)
{
    public static SolarSnapshot Live(SolarReading reading, string gridDirection, WeatherResponse? weather) =>
        new(SolarSnapshotKind.Live, reading, gridDirection, weather);

    public static SolarSnapshot Night(SolarReading reading, string gridDirection, WeatherResponse? weather) =>
        new(SolarSnapshotKind.Night, reading, gridDirection, weather);

    public static SolarSnapshot Waiting(WeatherResponse? weather) =>
        new(SolarSnapshotKind.Waiting, null, "Waiting", weather);

    public static SolarSnapshot Offline(WeatherResponse? weather) =>
        new(SolarSnapshotKind.Offline, null, "Offline", weather);
}

internal enum SolarSnapshotKind
{
    Live,
    Waiting,
    Offline,
    Night
}

