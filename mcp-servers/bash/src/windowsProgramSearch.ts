/** The variable that marks every program a command started; the search below looks for it. */
export const COMMAND_MARK_VARIABLE = 'FLUJO_COMMAND';

/**
 * Compiles and runs SEARCH_SOURCE. It uses no PowerShell modules: loading them
 * is slow on some Windows versions and fails under another shell's module path.
 */
export const SEARCH_SCRIPT = [
  '$options = [CodeDom.Compiler.CompilerParameters]::new()',
  '$options.GenerateInMemory = $true',
  "[void]$options.ReferencedAssemblies.Add('System.dll')",
  '$built = [Microsoft.CSharp.CSharpCodeProvider]::new().CompileAssemblyFromSource($options, $env:FLUJO_SEARCH_SOURCE)',
  'if ($built.Errors.HasErrors) { foreach ($problem in $built.Errors) { [Console]::Error.WriteLine($problem.ToString()) }; exit 2 }',
  "exit $built.CompiledAssembly.GetType('CommandPrograms').GetMethod('EndAll').Invoke($null, $null)",
].join('; ');

/**
 * Ends every program that carries one of the marks and looks again until two
 * looks in a row find none. C# 5, the version Windows PowerShell brings along.
 *
 * A program belongs to a command when its environment holds the mark, or when a
 * running program that belongs to it is its parent. Windows cannot show the
 * environment of a program that Git Bash put in its own place (`exec`), so Git
 * Bash itself is asked about those. Programs are ended through the handle they
 * were recognised by, so a reused process id never ends somebody else's program.
 *
 * Prints `left <mark> <pid> <name>` per program still running, then `looked`
 * when every look was complete.
 */
export const SEARCH_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class CommandPrograms {
  const uint MayEnd = 0x1, MayReadMemory = 0x10, MayQuery = 0x1000, MayWait = 0x100000;

  [StructLayout(LayoutKind.Sequential)]
  struct BasicInformation { public IntPtr ExitStatus, Peb, Affinity, Priority, Id, ParentId; }

  [DllImport("kernel32.dll")] static extern bool K32EnumProcesses([Out] uint[] ids, uint size, out uint used);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr handle, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr handle, out long born, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr handle, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] data, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr handle, int kind, ref BasicInformation data, int size, out int used);

  sealed class Program {
    public uint Id, ParentId;
    public long Born;
    public string File = "", Mark;
    public IntPtr Handle;
    public bool MayEnd;
  }

  static string[] marks;
  static long since;
  static string unixShell, unixRoot;

  static string Setting(string name) { return Environment.GetEnvironmentVariable(name) ?? ""; }

  static long ReadPointer(IntPtr handle, long address) {
    byte[] data = new byte[8]; IntPtr read;
    return ReadProcessMemory(handle, (IntPtr)address, data, (IntPtr)8, out read) ? BitConverter.ToInt64(data, 0) : 0;
  }

  static string MarkIn(string value) {
    foreach (string mark in marks) if (value.IndexOf(mark, StringComparison.Ordinal) >= 0) return mark;
    return null;
  }

  // Offsets of the 64-bit process environment block: ProcessParameters, then
  // Environment and EnvironmentSize inside it.
  static string MarkInEnvironment(IntPtr handle, IntPtr peb) {
    if (peb == IntPtr.Zero) return null;
    long parameters = ReadPointer(handle, (long)peb + 0x20);
    if (parameters == 0) return null;
    long address = ReadPointer(handle, parameters + 0x80), size = ReadPointer(handle, parameters + 0x3F0);
    if (address == 0 || size <= 0 || size > 16 * 1024 * 1024) return null;
    byte[] data = new byte[size]; IntPtr read;
    if (!ReadProcessMemory(handle, (IntPtr)address, data, (IntPtr)size, out read)) return null;
    string text = "\0" + Encoding.Unicode.GetString(data), name = "\0${COMMAND_MARK_VARIABLE}=";
    int start = text.IndexOf(name, StringComparison.Ordinal);
    if (start < 0) return null;
    start += name.Length;
    int end = text.IndexOf('\0', start);
    return MarkIn(end < 0 ? text.Substring(start) : text.Substring(start, end - start));
  }

  static Program Open(uint id) {
    Program program = new Program { Id = id, MayEnd = true };
    program.Handle = OpenProcess(MayEnd | MayReadMemory | MayQuery | MayWait, false, id);
    if (program.Handle == IntPtr.Zero) {
      program.MayEnd = false;
      program.Handle = OpenProcess(MayQuery | MayWait, false, id);
      if (program.Handle == IntPtr.Zero) return null;
    }
    long ended, kernel, user; int used;
    BasicInformation basic = new BasicInformation();
    if (GetProcessTimes(program.Handle, out program.Born, out ended, out kernel, out user) && program.Born >= since
      && WaitForSingleObject(program.Handle, 0) != 0
      && NtQueryInformationProcess(program.Handle, 0, ref basic, Marshal.SizeOf(typeof(BasicInformation)), out used) == 0) {
      program.ParentId = (uint)(long)basic.ParentId;
      StringBuilder file = new StringBuilder(32768); uint length = (uint)file.Capacity;
      if (QueryFullProcessImageNameW(program.Handle, 0, file, ref length)) program.File = file.ToString();
      if (program.MayEnd) program.Mark = MarkInEnvironment(program.Handle, basic.Peb);
      return program;
    }
    CloseHandle(program.Handle);
    return null;
  }

  static void FollowParents(Dictionary<uint, Program> programs) {
    for (bool found = true; found;) {
      found = false;
      foreach (Program program in programs.Values) {
        Program parent;
        if (program.Mark != null || !programs.TryGetValue(program.ParentId, out parent)) continue;
        if (parent.Mark == null || parent.Born > program.Born) continue;
        program.Mark = parent.Mark;
        found = true;
      }
    }
  }

  static bool AskUnixShell(Dictionary<uint, Program> programs) {
    StringBuilder ids = new StringBuilder(" ");
    foreach (Program program in programs.Values)
      if (program.Mark == null && program.File.StartsWith(unixRoot, StringComparison.OrdinalIgnoreCase)) ids.Append(program.Id).Append(' ');
    if (unixShell == "" || ids.Length == 1) return true;
    ProcessStartInfo start = new ProcessStartInfo(unixShell, "--noprofile --norc -s");
    start.UseShellExecute = false;
    start.CreateNoWindow = true;
    start.RedirectStandardInput = start.RedirectStandardOutput = true;
    start.EnvironmentVariables.Remove("BASH_ENV");
    try {
      using (Process shell = Process.Start(start)) {
        shell.StandardInput.Write("for d in /proc/[0-9]*; do read -r w < \"$d/winpid\" || continue\n"
          + "case \"" + ids + "\" in *\" $w \"*) ;; *) continue ;; esac\n"
          + "while IFS= read -r -d '' v; do case \"$v\" in ${COMMAND_MARK_VARIABLE}=*) echo \"$w $v\"; break ;; esac; done < \"$d/environ\"\n"
          + "done 2>/dev/null\necho looked\n");
        shell.StandardInput.Close();
        System.Threading.Tasks.Task<string> answer = shell.StandardOutput.ReadToEndAsync();
        if (!answer.Wait(15000)) { try { shell.Kill(); } catch (InvalidOperationException) { } return false; }
        foreach (string line in answer.Result.Split('\n')) {
          string[] parts = line.Trim().Split(new[] { ' ' }, 2);
          uint id; Program program;
          if (parts.Length == 2 && uint.TryParse(parts[0], out id) && programs.TryGetValue(id, out program)) program.Mark = MarkIn(parts[1]);
        }
        return answer.Result.Contains("looked");
      }
    } catch (Exception problem) {
      Console.Error.WriteLine(problem.Message);
      return false;
    }
  }

  static List<Program> Find(out bool complete) {
    uint[] ids = new uint[4096]; uint used;
    while (K32EnumProcesses(ids, (uint)ids.Length * 4, out used) && used >= ids.Length * 4) ids = new uint[ids.Length * 2];
    Dictionary<uint, Program> programs = new Dictionary<uint, Program>();
    for (int i = 0; i < used / 4; i++) {
      Program program = Open(ids[i]);
      if (program != null) programs[program.Id] = program;
    }
    FollowParents(programs);
    complete = used > 0 && AskUnixShell(programs);
    FollowParents(programs);
    List<Program> found = new List<Program>();
    foreach (Program program in programs.Values) {
      if (program.Mark != null) found.Add(program); else CloseHandle(program.Handle);
    }
    return found;
  }

  public static int EndAll() {
    if (IntPtr.Size != 8) { Console.Error.WriteLine("Needs 64-bit Windows PowerShell"); return 3; }
    marks = Setting("FLUJO_SEARCH_MARKS").Split(',');
    since = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(long.Parse(Setting("FLUJO_SEARCH_SINCE"))).ToFileTimeUtc();
    unixShell = Setting("FLUJO_SEARCH_UNIX_SHELL");
    unixRoot = Setting("FLUJO_SEARCH_UNIX_ROOT");
    Stopwatch clock = Stopwatch.StartNew();
    bool complete; List<Program> left; int looksWithoutFinds = 0;
    do {
      left = Find(out complete);
      looksWithoutFinds = left.Count == 0 ? looksWithoutFinds + 1 : 0;
      foreach (Program program in left) if (program.MayEnd) TerminateProcess(program.Handle, 1);
      Stopwatch wait = Stopwatch.StartNew();
      left.RemoveAll(delegate(Program program) {
        bool gone = WaitForSingleObject(program.Handle, (uint)Math.Max(0, 3000 - wait.ElapsedMilliseconds)) == 0;
        CloseHandle(program.Handle);
        return gone;
      });
      if (left.Count > 0 && left.TrueForAll(delegate(Program program) { return !program.MayEnd; })) break;
      if (looksWithoutFinds < 2) Thread.Sleep(50);
    } while ((looksWithoutFinds < 2 || !complete) && clock.ElapsedMilliseconds < 20000);
    foreach (Program program in left)
      Console.WriteLine("left " + program.Mark + " " + program.Id + " " + Regex.Replace(Path.GetFileName(program.File), "[^ -~]", "?"));
    if (complete) Console.WriteLine("looked");
    return 0;
  }
}
`;
