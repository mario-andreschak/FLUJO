import path from 'node:path';
import { spawn } from 'node:child_process';
import { killProcessTree } from '@flujo-ai/mcp-shared';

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
 * With `sparesWindows` a program with a window of its own stays, with all it started: the person sees it and
 * closes it, such as a browser. A console window counts only for the program Windows opened it for. The ones that
 * share it can be named as its owner too, once that program is gone.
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

  delegate bool WindowVisitor(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowVisitor visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);

  sealed class Program {
    public uint Id, ParentId;
    public long Born;
    public string File = "", Mark;
    public IntPtr Handle;
    public bool MayEnd, Stays;
  }

  static string[] marks;
  static long since;
  static string unixShell, unixRoot;
  static bool sparesWindows;
  static uint keeps;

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

  static bool HasOwnConsole(uint id, Dictionary<uint, Program> programs) {
    foreach (Program program in programs.Values)
      if (program.ParentId == id && Path.GetFileName(program.File).Equals("conhost.exe", StringComparison.OrdinalIgnoreCase)) return true;
    return false;
  }

  static void SpareWindows(Dictionary<uint, Program> programs) {
    EnumWindows(delegate(IntPtr window, IntPtr data) {
      uint id; Program owner;
      GetWindowThreadProcessId(window, out id);
      if (!IsWindowVisible(window) || !programs.TryGetValue(id, out owner) || owner.Mark == null) return true;
      StringBuilder name = new StringBuilder(256);
      GetClassNameW(window, name, name.Capacity);
      if (name.ToString() != "ConsoleWindowClass" || HasOwnConsole(id, programs)) owner.Stays = true;
      return true;
    }, IntPtr.Zero);
  }

  // The program that asked for this search can belong to the marked ones itself.
  static void SpareThisSearch(Dictionary<uint, Program> programs) {
    Program program;
    for (uint id = (uint)Process.GetCurrentProcess().Id; id != keeps && programs.TryGetValue(id, out program) && program.Mark != null && !program.Stays; id = program.ParentId)
      program.Stays = true;
  }

  static void SpareWhatTheyStarted(Dictionary<uint, Program> programs) {
    for (bool found = true; found;) {
      found = false;
      foreach (Program program in programs.Values) {
        Program parent;
        if (program.Stays || !programs.TryGetValue(program.ParentId, out parent) || !parent.Stays || parent.Born > program.Born) continue;
        program.Stays = found = true;
      }
    }
  }

  // Every Unix program of Git for Windows lies beside its bash.exe.
  static void FindUnixShell(Dictionary<uint, Program> programs) {
    foreach (Program program in programs.Values) {
      int at = program.File.IndexOf("\\usr\\bin\\", StringComparison.OrdinalIgnoreCase);
      if (at < 0 || !File.Exists(program.File.Substring(0, at) + "\\usr\\bin\\bash.exe")) continue;
      unixRoot = program.File.Substring(0, at + 1);
      unixShell = unixRoot + "usr\\bin\\bash.exe";
      return;
    }
  }

  static bool AskUnixShell(Dictionary<uint, Program> programs) {
    if (unixShell == "") FindUnixShell(programs);
    if (unixShell == "") return true;
    StringBuilder ids = new StringBuilder(" ");
    foreach (Program program in programs.Values)
      if (program.Mark == null && program.File.StartsWith(unixRoot, StringComparison.OrdinalIgnoreCase)) ids.Append(program.Id).Append(' ');
    if (ids.Length == 1) return true;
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
    if (sparesWindows) SpareWindows(programs);
    SpareThisSearch(programs);
    SpareWhatTheyStarted(programs);
    List<Program> found = new List<Program>();
    foreach (Program program in programs.Values) {
      if (program.Mark != null && !program.Stays && program.Id != keeps) found.Add(program); else CloseHandle(program.Handle);
    }
    return found;
  }

  public static int EndAll() {
    if (IntPtr.Size != 8) { Console.Error.WriteLine("Needs 64-bit Windows PowerShell"); return 3; }
    marks = Setting("FLUJO_SEARCH_MARKS").Split(',');
    since = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(long.Parse(Setting("FLUJO_SEARCH_SINCE"))).ToFileTimeUtc();
    unixShell = Setting("FLUJO_SEARCH_UNIX_SHELL");
    unixRoot = Setting("FLUJO_SEARCH_UNIX_ROOT");
    sparesWindows = Setting("FLUJO_SEARCH_SPARES_WINDOWS") == "1";
    uint.TryParse(Setting("FLUJO_SEARCH_KEEPS"), out keeps);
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

/** A search takes about two seconds; an overloaded PC needs far longer to start one. */
const SEARCH_TIMEOUT_MS = 60_000;

export interface RunningProgram {
  pid: number;
  name: string;
}

export interface FoundPrograms {
  /** What still runs, by mark. */
  stillRunning: Map<string, RunningProgram[]>;
  checked: boolean;
}

export interface MarkedPrograms {
  marks: string[];
  /** Nothing that started before this time is looked at. */
  since: number;
  /** The bash.exe of Git for Windows; without it the search finds it beside the programs that run. */
  unixShell?: string;
  sparesWindows?: boolean;
  /** One program with the mark that stays. */
  keeps?: number;
  onProblem?: (problem: string) => void;
}

/** Ends every program with one of the marks. Goes on to its end when the program that asked is gone. */
export function endMarkedWindowsPrograms({ marks, since, unixShell = '', sparesWindows, keeps, onProblem }: MarkedPrograms): Promise<FoundPrograms> {
  const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const system = path.join(windows, 'System32');
  const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FLUJO_SEARCH_SOURCE: SEARCH_SOURCE,
    FLUJO_SEARCH_MARKS: marks.join(','),
    FLUJO_SEARCH_SINCE: String(since),
    FLUJO_SEARCH_UNIX_SHELL: unixShell,
    // Git for Windows has its bash.exe in both <root>\bin and <root>\usr\bin.
    FLUJO_SEARCH_UNIX_ROOT: unixShell && `${path.dirname(unixShell).replace(/(?:[\\/]usr)?[\\/]bin$/i, '')}${path.sep}`,
    FLUJO_SEARCH_SPARES_WINDOWS: sparesWindows ? '1' : '',
    FLUJO_SEARCH_KEEPS: keeps === undefined ? '' : String(keeps),
  };
  delete env[COMMAND_MARK_VARIABLE];
  return new Promise((resolve) => {
    let output = '';
    let problem = '';
    // Windows ends a server's own children with the server, but not their children.
    // Going through cmd lets a search finish after the server stopped.
    const helper = spawn(
      path.join(system, 'cmd.exe'),
      ['/d', '/s', '/c', `""${powershell}" -NoLogo -NoProfile -NonInteractive -Command "${SEARCH_SCRIPT}""`],
      { cwd: system, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'], env },
    );
    const timer = setTimeout(() => {
      killProcessTree(helper);
      finish();
    }, SEARCH_TIMEOUT_MS);
    helper.stdout.on('data', (chunk: Buffer) => { output += chunk; });
    helper.stderr.on('data', (chunk: Buffer) => { problem += chunk; });
    const finish = () => {
      clearTimeout(timer);
      if (problem.trim()) onProblem?.(problem.trim().slice(0, 2_000));
      const stillRunning = new Map<string, RunningProgram[]>();
      for (const [, mark, pid, name] of output.matchAll(/^left (\S+) (\d+) (.*?)\r?$/gm)) {
        stillRunning.set(mark, [...stillRunning.get(mark) ?? [], { pid: Number(pid), name }]);
      }
      resolve({ stillRunning, checked: /^looked\r?$/m.test(output) });
    };
    helper.once('error', (error) => {
      problem += error.message;
      finish();
    });
    helper.once('close', finish);
  });
}
