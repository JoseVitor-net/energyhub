' EnergyHub Agent launcher — starts the Node agent hidden (no console window).
' Used by the "EnergyHub Agent" Scheduled Task (install.ps1).
Dim fso, shell, dir
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
' Wait=True keeps this script (the task action) alive with the agent, so
' Stop-ScheduledTask actually terminates the agent process tree.
shell.Run "node.exe """ & dir & "\agent.mjs""", 0, True
