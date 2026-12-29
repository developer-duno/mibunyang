' Runs notify-subscribers.bat without a console window (closing that window midway would cut the sending short).
Dim sh, fso
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
WScript.Quit sh.Run("""" & fso.GetParentFolderName(WScript.ScriptFullName) & "\notify-subscribers.bat""", 0, True)
