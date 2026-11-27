using Microsoft.Windows.Widgets.Providers;
using System.Collections.Concurrent;

namespace SunpathWidget;

internal sealed class SunpathSolarWidgetProvider : IWidgetProvider
{
    private static readonly ConcurrentDictionary<string, WidgetRecord> Widgets = new();
    private static readonly HashSet<string> ActiveWidgetIds = new();
    private static readonly object Gate = new();
    private static readonly ManualResetEvent EmptyWidgetListEvent = new(false);
    private static readonly SolarClient Client = new();
    private static CancellationTokenSource? pollCts;
    private static Task? pollTask;

    public SunpathSolarWidgetProvider()
    {
        try
        {
            foreach (var widgetInfo in WidgetManager.GetDefault().GetWidgetInfos())
            {
                var context = widgetInfo.WidgetContext;
                Widgets.TryAdd(context.Id, new WidgetRecord(context.Id, context.DefinitionId));
            }
        }
        catch
        {
            // The widget host can recreate us before the manager is ready. The next
            // CreateWidget callback will hydrate the current widget set.
        }
    }

    public static ManualResetEvent GetEmptyWidgetListEvent() => EmptyWidgetListEvent;

    public static void DisposeShared()
    {
        StopPolling();
        Client.Dispose();
    }

    public void CreateWidget(WidgetContext widgetContext)
    {
        EmptyWidgetListEvent.Reset();
        Widgets[widgetContext.Id] = new WidgetRecord(widgetContext.Id, widgetContext.DefinitionId);
        _ = UpdateWidgetAsync(widgetContext.Id);
    }

    public void DeleteWidget(string widgetId, string customState)
    {
        Widgets.TryRemove(widgetId, out _);
        lock (Gate)
        {
            ActiveWidgetIds.Remove(widgetId);
            if (ActiveWidgetIds.Count == 0)
            {
                StopPolling();
            }
        }

        if (Widgets.IsEmpty)
        {
            EmptyWidgetListEvent.Set();
        }
    }

    public void OnActionInvoked(WidgetActionInvokedArgs actionInvokedArgs)
    {
        if (string.Equals(actionInvokedArgs.Verb, "refresh", StringComparison.OrdinalIgnoreCase))
        {
            _ = UpdateWidgetAsync(actionInvokedArgs.WidgetContext.Id);
        }
    }

    public void OnWidgetContextChanged(WidgetContextChangedArgs contextChangedArgs)
    {
        _ = UpdateWidgetAsync(contextChangedArgs.WidgetContext.Id);
    }

    public void Activate(WidgetContext widgetContext)
    {
        Widgets[widgetContext.Id] = new WidgetRecord(widgetContext.Id, widgetContext.DefinitionId);
        lock (Gate)
        {
            ActiveWidgetIds.Add(widgetContext.Id);
            StartPollingLocked();
        }

        _ = UpdateWidgetAsync(widgetContext.Id);
    }

    public void Deactivate(string widgetId)
    {
        lock (Gate)
        {
            ActiveWidgetIds.Remove(widgetId);
            if (ActiveWidgetIds.Count == 0)
            {
                StopPolling();
            }
        }
    }

    private static void StartPollingLocked()
    {
        if (pollTask is { IsCompleted: false })
        {
            return;
        }

        pollCts = new CancellationTokenSource();
        pollTask = Task.Run(() => PollWhileActiveAsync(pollCts.Token));
    }

    private static void StopPolling()
    {
        pollCts?.Cancel();
        pollCts?.Dispose();
        pollCts = null;
        pollTask = null;
    }

    private static async Task PollWhileActiveAsync(CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                string[] activeIds;
                lock (Gate)
                {
                    activeIds = ActiveWidgetIds.ToArray();
                }

                foreach (var widgetId in activeIds)
                {
                    await UpdateWidgetAsync(widgetId, cancellationToken);
                }

                await Task.Delay(TimeSpan.FromSeconds(60), cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
    }

    private static async Task UpdateWidgetAsync(string widgetId, CancellationToken cancellationToken = default)
    {
        try
        {
            if (!Widgets.ContainsKey(widgetId))
            {
                return;
            }

            var snapshot = await Client.FetchAsync(cancellationToken);
            var updateOptions = new WidgetUpdateRequestOptions(widgetId)
            {
                Template = WidgetCard.TemplateJson,
                Data = WidgetCard.BuildDataJson(snapshot, DateTimeOffset.Now),
                CustomState = snapshot.Kind.ToString()
            };

            WidgetManager.GetDefault().UpdateWidget(updateOptions);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
        catch
        {
            // Widget host callbacks are best-effort; the next activation, refresh, or poll
            // will try again without taking down the provider process.
        }
    }

    private sealed record WidgetRecord(string Id, string DefinitionId);
}
