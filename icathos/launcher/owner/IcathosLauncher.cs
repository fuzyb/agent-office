// Icathos.exe: the one-click launcher's console-free entry (the one-click launcher design, L4, section 3).
//
// WHY A COMPILED STUB: Windows gives a console window to any console-subsystem program (node.exe, powershell.exe)
// before its own code runs. This file is built as a GUI-subsystem program (/target:winexe), which gets no console;
// it then starts Node with CreateNoWindow, so Node gets none either. Electron is a GUI program, and the launcher
// starts the office hidden. Result: one click, no console window, no browser.
//
// HOW IT IS BUILT (by the owner's install script only, on the owner's PC, with the C# compiler that ships with Windows):
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /optimize+
//     /reference:System.Web.Extensions.dll /out:Icathos.exe IcathosLauncher.cs
// The exe goes in the launcher folder, %LOCALAPPDATA%\Icathos\launcher\, beside main.js and launcher.json.
//
// WHAT IT DOES, and nothing else:
//   - reads launcher.json beside it, and uses only its "node" value (a full path to node.exe);
//   - runs exactly: "<node>" "<this folder>\main.js", in this folder, hidden, with stdout read;
//   - IGNORES every command-line argument (a file dropped on the shortcut passes nothing on);
//   - reads one handshake line within 60 s:
//       "ICATHOS_LAUNCH ok <kind>"     -> exits;
//       "ICATHOS_LAUNCH error <text>"  -> shows <text> in a message box, then exits;
//       no line in time                -> says so, with the log's path, then exits.
//   - never stops, kills or waits on anything: the launcher keeps running after this exits.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class IcathosLauncher
{
    private const string Title = "Icathos";
    private const string Handshake = "ICATHOS_LAUNCH ";
    private const int HandshakeMs = 60000;
    private const int MaxConfigBytes = 4096;

    [STAThread]
    private static int Main()
    {
        string here = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(here, "main.js");
        string logHint = Path.Combine(Path.GetDirectoryName(here.TrimEnd('\\')) ?? here, "logs", "launcher.log");

        string node = ReadNode(Path.Combine(here, "launcher.json"));
        if (node == null)
        {
            return Fail("launcher.json is missing or doesn't name node.exe. Run the Icathos install script again.");
        }
        if (!File.Exists(node) || !File.Exists(script))
        {
            return Fail("Node or the Icathos launcher isn't where launcher.json says. Run the Icathos install script again.");
        }

        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = node;
        start.Arguments = Quote(script);
        start.WorkingDirectory = here;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = false;
        start.RedirectStandardInput = false;

        Process launcher;
        try
        {
            launcher = Process.Start(start);
        }
        catch (Exception)
        {
            return Fail("Node couldn't be started. Run the Icathos install script again.");
        }
        if (launcher == null)
        {
            return Fail("Node couldn't be started. Run the Icathos install script again.");
        }

        string line = null;
        Thread reader = new Thread(delegate ()
        {
            try
            {
                string l;
                while ((l = launcher.StandardOutput.ReadLine()) != null)
                {
                    if (l.StartsWith(Handshake, StringComparison.Ordinal)) { line = l; return; }
                }
            }
            catch (Exception) { }
        });
        reader.IsBackground = true;
        reader.Start();
        if (!reader.Join(HandshakeMs))
        {
            return Fail("Icathos is taking long to start. If it doesn't open, look at " + logHint);
        }
        if (line == null)
        {
            return Fail("Icathos stopped before it started. Look at " + logHint);
        }

        string rest = line.Substring(Handshake.Length);
        if (rest.StartsWith("ok", StringComparison.Ordinal)) return 0;
        if (rest.StartsWith("error ", StringComparison.Ordinal)) return Fail(Bounded(rest.Substring("error ".Length)));
        return Fail("Icathos answered something unexpected. Look at " + logHint);
    }

    /** The "node" value of launcher.json: a full path, or null. Nothing else in the file is used. */
    private static string ReadNode(string file)
    {
        try
        {
            FileInfo info = new FileInfo(file);
            if (!info.Exists || info.Length > MaxConfigBytes) return null;
            string text = File.ReadAllText(file);
            Dictionary<string, object> settings = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
            object value;
            if (settings == null || !settings.TryGetValue("node", out value)) return null;
            string node = value as string;
            if (string.IsNullOrEmpty(node) || !Path.IsPathRooted(node) || node.IndexOf('"') >= 0) return null;
            string name = Path.GetFileName(node);
            if (!string.Equals(name, "node.exe", StringComparison.OrdinalIgnoreCase)) return null;
            return node;
        }
        catch (Exception)
        {
            return null;
        }
    }

    private static string Quote(string p)
    {
        return "\"" + p + "\"";
    }

    private static string Bounded(string text)
    {
        string t = (text ?? "").Trim();
        return t.Length > 300 ? t.Substring(0, 300) : t;
    }

    private static int Fail(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return 1;
    }
}
