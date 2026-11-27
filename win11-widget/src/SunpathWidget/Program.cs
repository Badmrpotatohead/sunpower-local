using System.Runtime.InteropServices;
using COM;
using Microsoft.Win32;

namespace SunpathWidget;

internal static class Program
{
    private const uint ClsctxLocalServer = 0x4;
    private const uint RegclsMultipleUse = 0x1;

    [DllImport("ole32.dll")]
    private static extern int CoRegisterClassObject(
        [MarshalAs(UnmanagedType.LPStruct)] Guid rclsid,
        [MarshalAs(UnmanagedType.IUnknown)] object pUnk,
        uint dwClsContext,
        uint flags,
        out uint lpdwRegister);

    [DllImport("ole32.dll")]
    private static extern int CoRevokeClassObject(uint dwRegister);

    [STAThread]
    private static int Main()
    {
        try
        {
            Log("Starting SunpathWidget...");

            RegisterComServer();
            Log("COM server registered in registry.");

            WinRT.ComWrappersSupport.InitializeComWrappers();
            Log("WinRT initialized.");

            var clsid = Guid.Parse(Constants.ProviderClsid);
            var hr = CoRegisterClassObject(
                clsid,
                new WidgetProviderFactory<SunpathSolarWidgetProvider>(),
                ClsctxLocalServer,
                RegclsMultipleUse,
                out var cookie);

            if (hr < 0)
            {
                Log($"CoRegisterClassObject failed: 0x{hr:X8}");
                Marshal.ThrowExceptionForHR(hr);
            }

            Log("COM class object registered. Waiting for widget host...");

            try
            {
                using var emptyWidgetListEvent = SunpathSolarWidgetProvider.GetEmptyWidgetListEvent();
                emptyWidgetListEvent.WaitOne();
            }
            finally
            {
                SunpathSolarWidgetProvider.DisposeShared();
                CoRevokeClassObject(cookie);
            }

            return 0;
        }
        catch (Exception ex)
        {
            Log($"FATAL: {ex}");
            File.WriteAllText(Path.Combine(Path.GetTempPath(), "SunpathWidget.crash.txt"), ex.ToString());
            return -1;
        }
    }

    private static void Log(string message)
    {
        var line = $"[{DateTime.Now:HH:mm:ss}] {message}";
        Console.WriteLine(line);
        try
        {
            File.AppendAllText(Path.Combine(Path.GetTempPath(), "SunpathWidget.log"), line + Environment.NewLine);
        }
        catch { }
    }

    private static void RegisterComServer()
    {
        var exePath = Environment.ProcessPath
                      ?? System.Diagnostics.Process.GetCurrentProcess().MainModule!.FileName;

        using (var key = Registry.CurrentUser.CreateSubKey(
                   $@"SOFTWARE\Classes\CLSID\{{{Constants.ProviderClsid}}}\LocalServer32"))
        {
            key.SetValue(string.Empty, exePath);
        }

        using var startupKey = Registry.CurrentUser.OpenSubKey(
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", writable: true);
        startupKey?.SetValue("SunpathWidgetProvider", $"\"{exePath}\"");
    }
}
