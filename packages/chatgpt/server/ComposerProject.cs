using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// Read-only. Return only the index of a known composer label in the foreground
// desktop window. Never activate a window, invoke a control or read an editor.
internal static class ComposerProject
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    private static void Main()
    {
        try
        {
            var names = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8).ReadToEnd().Split('\n');
            var window = GetForegroundWindow();
            int pid;
            if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0) return;
            var process = Process.GetProcessById(pid).ProcessName;
            if (process != "ChatGPT" && process != "Codex") return;

            var filter = new AndCondition(
                new OrCondition(
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox)),
                new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
                new OrCondition(names.Select(name => new PropertyCondition(AutomationElement.NameProperty, name)).ToArray()));
            var root = AutomationElement.FromHandle(window);
            // Chromium can publish the accessibility tree after the first query.
            for (int attempt = 0; attempt < 2; attempt++)
            {
                if (attempt != 0) Thread.Sleep(180);
                if (window != GetForegroundWindow()) return;
                var matches = root.FindAll(TreeScope.Descendants, filter);
                if (matches.Count > 1) return;
                if (matches.Count == 1 && window == GetForegroundWindow())
                {
                    Console.Write(Array.IndexOf(names, matches[0].Current.Name));
                    return;
                }
            }
        }
        catch (Exception)
        {
            // A closed window or unavailable accessibility provider yields no match.
        }
    }
}
