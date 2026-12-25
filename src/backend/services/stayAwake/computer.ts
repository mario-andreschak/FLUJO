import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { thisMachineKind } from '@/backend/services/fleet/identity';

/**
 * What keeps a computer awake: a program of the system that runs until this FLUJO ends, also after a crash or a kill,
 * or until it is ended itself. The screen may turn off, and sleep chosen by a person or by closing the lid stays
 * possible. Each system has its own program; Linux has one for each kind of desktop.
 */

const run = promisify(execFile);
const ANSWER_WAIT_MS = 5_000;
const POWER_SUPPLIES = '/sys/class/power_supply';
const WHY = 'Agents are working';

export interface Program {
  command: string;
  args: string[];
}

/** SetThreadExecutionState counts for as long as the thread that asked for it lives. */
const windowsScript = (pid: number, onlyPluggedIn: boolean): string => `
$ErrorActionPreference = 'Stop'
Microsoft.PowerShell.Utility\\Add-Type -Namespace Flujo -Name Power -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct Status { public byte OnMains, Battery, Percent, Saver; public int Left, Full; }
[DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(out Status status);
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint state);
'@
$continuous = 2147483648
$systemRequired = 1
$flujo = Microsoft.PowerShell.Management\\Get-Process -Id ${pid}
do {
  $status = Microsoft.PowerShell.Utility\\New-Object 'Flujo.Power+Status'
  $onBattery = [Flujo.Power]::GetSystemPowerStatus([ref]$status) -and $status.OnMains -eq 0
  $isHeld = -not (${onlyPluggedIn ? '$true' : '$false'} -and $onBattery)
  [void][Flujo.Power]::SetThreadExecutionState($continuous + $systemRequired * [int]$isHeld)
} until ($flujo.WaitForExit(10000))
`;

async function isMacOnBattery(): Promise<boolean> {
  const { stdout } = await run('/usr/bin/pmset', ['-g', 'batt'], { timeout: ANSWER_WAIT_MS });
  return stdout.includes("'Battery Power'");
}

async function isLinuxOnBattery(): Promise<boolean> {
  const names = await fs.readdir(POWER_SUPPLIES);
  const supplies = await Promise.all(names.map(async (name) => {
    const [type, online, status, scope] = await Promise.all(['type', 'online', 'status', 'scope'].map(async (fact) =>
      (await fs.readFile(path.join(POWER_SUPPLIES, name, fact), 'utf8').catch(() => '')).trim()));
    return { isMains: type !== 'Battery' && online === '1', isDraining: type === 'Battery' && status === 'Discharging' && scope !== 'Device' };
  }));
  return supplies.some(({ isDraining }) => isDraining) && !supplies.some(({ isMains }) => isMains);
}

/** A computer that does not tell where its power comes from counts as plugged in. */
const unlessOnBattery = async (onlyPluggedIn: boolean, isOnBattery: () => Promise<boolean>, programs: Program[]): Promise<Program[]> =>
  (onlyPluggedIn && await isOnBattery().catch(() => false) ? [] : programs);

/** A server and a container do not fall asleep by themselves. On Linux only a desktop does. */
export function mayFallAsleep(platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (thisMachineKind(env) !== 'desktop') return false;
  return platform === 'win32' || platform === 'darwin' || (platform === 'linux' && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY));
}

/** The programs that have to run now for this computer to stay awake. None on battery when it stays awake only plugged in. */
export async function programsThatKeepAwake(
  { onlyPluggedIn }: { onlyPluggedIn: boolean }, platform = process.platform, pid = process.pid,
): Promise<Program[]> {
  if (platform === 'win32') {
    const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return [{ command: powershell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsScript(pid, onlyPluggedIn)] }];
  }
  if (platform === 'darwin') {
    return unlessOnBattery(onlyPluggedIn, isMacOnBattery, [{ command: '/usr/bin/caffeinate', args: ['-i', '-w', String(pid)] }]);
  }
  const untilFlujoEnds = ['tail', `--pid=${pid}`, '-f', '/dev/null'];
  return unlessOnBattery(onlyPluggedIn, isLinuxOnBattery, [
    { command: 'gnome-session-inhibit', args: ['--app-id', 'FLUJO', '--reason', WHY, '--inhibit', 'suspend', ...untilFlujoEnds] },
    { command: 'kde-inhibit', args: ['--power', '--', ...untilFlujoEnds] },
    { command: 'systemd-inhibit', args: ['--what=idle', '--who=FLUJO', `--why=${WHY}`, ...untilFlujoEnds] },
  ]);
}
