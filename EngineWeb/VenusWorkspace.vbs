Option Explicit
Dim shell, folder, script
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
script = " -3 """ & folder & "\open_workspace.py"""

' Invoke the launcher directly, regardless of the user's Python file associations.
On Error Resume Next
shell.Run "pyw.exe" & script, 0, False
If Err.Number <> 0 Then
    Err.Clear
    shell.Run "py.exe" & script, 0, False
    If Err.Number <> 0 Then
        MsgBox "Install Python 3.10 or later with the Windows Python launcher (py).", vbExclamation, "VenusWorkspace"
        WScript.Quit 1
    End If
End If
