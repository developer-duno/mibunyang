' Runs lh-sale-watch.bat without a console window (every 10 minutes, a window would flash on the desktop).
Dim sh, fso
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
WScript.Quit sh.Run("""" & fso.GetParentFolderName(WScript.ScriptFullName) & "\lh-sale-watch.bat""", 0, True)
