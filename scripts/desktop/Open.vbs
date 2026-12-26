Option Explicit
Dim shell, fs, here, command, result
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
here = fs.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
command = "node.exe ""launch.mjs"" ui"
On Error Resume Next
result = shell.Run(command, 0, True)
If Err.Number <> 0 Then
  MsgBox "GlowOS 找不到 Node.js。请确认 Node.js 24 或更新版可以从 PATH 启动。", 48, "GlowOS"
ElseIf result <> 0 Then
  MsgBox "GlowOS 未能打开。请在发布目录打开终端，运行 node launch.mjs doctor 查看诊断。", 48, "GlowOS"
End If
