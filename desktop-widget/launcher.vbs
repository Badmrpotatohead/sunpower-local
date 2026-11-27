' Desktop widget launcher - self-contained, takes no arguments.
' Launches the bundled Electron with this project's folder, no console window.
' Double-click it, or point a shortcut at it.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = fso.BuildPath(appDir, "node_modules\electron\dist\electron.exe")

' Quote both paths so folders with spaces in their names work.
shell.Run """" & electronExe & """ """ & appDir & """", 0, False

Set shell = Nothing
Set fso = Nothing
