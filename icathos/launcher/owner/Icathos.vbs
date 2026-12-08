' Icathos.vbs: the FALLBACK console-free entry (the one-click launcher design, L4, section 3), for a PC whose policy
' blocks the compiled Icathos.exe. Prefer Icathos.exe: VBScript is being phased out of Windows, and this fallback
' cannot show the launcher's error message (a hidden program's output can't be read from VBScript), so a failure
' is only in %LOCALAPPDATA%\Icathos\logs\launcher.log.
'
' The shortcut's target is C:\Windows\System32\wscript.exe (a windowless program), with this file as its one
' argument. Put this file in the launcher folder, %LOCALAPPDATA%\Icathos\launcher\, beside main.js and launcher.json.
'
' What it does, and nothing else:
'   - reads launcher.json beside it, and uses only its "node" value (a full path to node.exe);
'   - runs exactly: "<node>" "<this folder>\main.js", in this folder, with its window hidden (style 0), not waiting;
'   - IGNORES WScript.Arguments: nothing passed to it reaches Node.
Option Explicit

Dim fso, shell, here, cfgFile, text, node, script
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
cfgFile = fso.BuildPath(here, "launcher.json")
script = fso.BuildPath(here, "main.js")

If Not fso.FileExists(cfgFile) Then Fail "launcher.json is missing. Run the Icathos install script again."
If fso.GetFile(cfgFile).Size > 4096 Then Fail "launcher.json is too big to be the launcher's settings."
text = fso.OpenTextFile(cfgFile, 1).ReadAll()
node = NodeOf(text)
If node = "" Then Fail "launcher.json doesn't name node.exe. Run the Icathos install script again."
If Not fso.FileExists(node) Or Not fso.FileExists(script) Then Fail "Node or the Icathos launcher isn't where launcher.json says. Run the Icathos install script again."

shell.CurrentDirectory = here
shell.Run """" & node & """ """ & script & """", 0, False

' The "node" value of the JSON text: its JSON string unescaped (only \\ and \/ occur in a Windows path), or "".
Function NodeOf(json)
  Dim re, m, v
  NodeOf = ""
  Set re = New RegExp
  re.Pattern = """node""\s*:\s*""((?:[^""\\]|\\.)*)"""
  Set m = re.Execute(json)
  If m.Count <> 1 Then Exit Function
  v = m(0).SubMatches(0)
  v = Replace(Replace(v, "\/", "/"), "\\", "\")
  If InStr(v, """") > 0 Or InStr(v, "\") = 0 Then Exit Function
  If LCase(fso.GetFileName(v)) <> "node.exe" Then Exit Function
  If Mid(v, 2, 2) <> ":\" And Left(v, 2) <> "\\" Then Exit Function
  NodeOf = v
End Function

Sub Fail(message)
  MsgBox message, vbExclamation, "Icathos"
  WScript.Quit 1
End Sub
