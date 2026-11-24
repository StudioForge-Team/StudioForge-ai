using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

[assembly: AssemblyTitle("StudioForge Contribute - turn off in Settings > Lend a little of this PC")]
[assembly: AssemblyDescription("Runs StudioForge AI's local contribution training. Turn it off with the switch in StudioForge AI > Settings & add-ons > Lend a little of this PC, or quit StudioForge AI.")]
[assembly: AssemblyProduct("StudioForge")]
[assembly: AssemblyCompany("StudioForge")]
[assembly: AssemblyCopyright("Copyright StudioForge")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

namespace StudioForge
{
    internal static class ContributeLauncher
    {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimitInformation
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimitInformation
        {
            public BasicLimitInformation BasicLimitInformation;
            public IoCounters IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        private const uint KillOnJobClose = 0x2000;
        private const int ExtendedLimitInformationClass = 9;

        private static int Main(string[] args)
        {
            try { SetCurrentProcessExplicitAppUserModelID("com.studioforge.ai"); }
            catch { }

            if (args.Length == 0)
            {
                try { Console.Error.WriteLine("StudioForge Contribute: no trainer script was passed."); }
                catch { }
                return 2;
            }

            // The installer carries its own Python + PyTorch CPU runtime. A development build can
            // still fall back to a normal Python on PATH.
            string bundled = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "trainer", "runtime", "python.exe");
            string[][] candidates = new string[][]
            {
                new string[] { bundled, "" },
                new string[] { "python", "" },
                new string[] { "python3", "" },
                new string[] { "py", "-3 " },
            };

            Process trainer = null;
            string startError = "no Python runtime was found";
            foreach (string[] candidate in candidates)
            {
                if (candidate[0].Length == 0) continue;
                if (candidate[0] == bundled && !File.Exists(bundled)) continue;

                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = candidate[0];
                start.Arguments = candidate[1] + Join(args);
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                start.WorkingDirectory = Environment.CurrentDirectory;
                // The app reads the trainer's step lines from the launcher's own stdout.
                // Python is a separate process, so pass its output through unchanged.
                start.RedirectStandardOutput = true;
                start.RedirectStandardError = true;
                start.EnvironmentVariables["PYTHONUTF8"] = "1";
                if (candidate[0] == bundled) start.EnvironmentVariables["PYTHONNOUSERSITE"] = "1";

                try
                {
                    trainer = Process.Start(start);
                    if (trainer != null) break;
                    startError = candidate[0] + " returned no process";
                }
                catch (Exception error)
                {
                    startError = candidate[0] + ": " + error.Message;
                }
            }
            if (trainer == null)
            {
                try { Console.Error.WriteLine("StudioForge Contribute: could not start Python. " + startError); }
                catch { }
                return 1;
            }

            trainer.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line)
            {
                if (line.Data != null) WriteStandard(line.Data, false);
            };
            trainer.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line)
            {
                if (line.Data != null) WriteStandard(line.Data, true);
            };
            trainer.BeginOutputReadLine();
            trainer.BeginErrorReadLine();

            // The app stops a pass by terminating this launcher. Keeping Python in a
            // kill-on-close job makes sure the trainer goes with it instead of lingering.
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job != IntPtr.Zero)
            {
                ExtendedLimitInformation info = new ExtendedLimitInformation();
                info.BasicLimitInformation.LimitFlags = KillOnJobClose;
                int size = Marshal.SizeOf(typeof(ExtendedLimitInformation));
                IntPtr memory = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.StructureToPtr(info, memory, false);
                    SetInformationJobObject(job, ExtendedLimitInformationClass, memory, (uint)size);
                }
                finally { Marshal.FreeHGlobal(memory); }
                AssignProcessToJobObject(job, trainer.Handle);
            }

            trainer.WaitForExit();
            // A second wait lets the asynchronous output handlers drain before exit.
            trainer.WaitForExit();
            int code = trainer.ExitCode;
            if (job != IntPtr.Zero) CloseHandle(job);
            return code;
        }

        private static void WriteStandard(string line, bool error)
        {
            try
            {
                if (error) Console.Error.WriteLine(line);
                else Console.Out.WriteLine(line);
                Console.Out.Flush();
                Console.Error.Flush();
            }
            catch
            {
                // The app may have closed the pipe while the trainer is stopping.
            }
        }

        private static string Join(string[] values)
        {
            StringBuilder text = new StringBuilder();
            for (int index = 0; index < values.Length; index++)
            {
                if (index > 0) text.Append(' ');
                text.Append(Quote(values[index]));
            }
            return text.ToString();
        }

        /** Windows command-line quoting: backslashes only matter before a quote. */
        private static string Quote(string value)
        {
            if (value.Length == 0) return "\"\"";
            if (value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
            StringBuilder text = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char character in value)
            {
                if (character == '\\')
                {
                    backslashes++;
                }
                else if (character == '"')
                {
                    text.Append('\\', backslashes * 2 + 1);
                    text.Append('"');
                    backslashes = 0;
                }
                else
                {
                    text.Append('\\', backslashes);
                    text.Append(character);
                    backslashes = 0;
                }
            }
            text.Append('\\', backslashes * 2);
            text.Append('"');
            return text.ToString();
        }
    }
}
