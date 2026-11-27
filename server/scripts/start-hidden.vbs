' Starts SunPower Local (server + poller) with no console window.
' Used by install-startup.ps1; you can also double-click it.
Set fso = CreateObject("Scripting.FileSystemObject")
serverDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = serverDir
sh.Run "node """ & fso.BuildPath(serverDir, "run.js") & """", 0, False
Set sh = Nothing
