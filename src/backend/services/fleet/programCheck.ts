import { promises as fs, constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MCPServerConfig } from '@/shared/types/mcp';

/**
 * Whether the programs a tool server starts exist on this machine. A copied tool server whose program is missing
 * is still stored (switched off) and named in the copy result, never dropped silently.
 */

async function isFile(candidate: string, executable = true): Promise<boolean> {
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile()) return false;
    if (executable && process.platform !== 'win32') await fs.access(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Finds `command` as a path or on PATH (with PATHEXT on Windows). */
export async function findProgram(command: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const name = command.trim();
  if (!name) return null;
  const extensions = process.platform === 'win32'
    ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase())]
    : [''];
  const candidates = path.isAbsolute(name) || name.includes('/') || name.includes('\\')
    ? extensions.map(ext => path.resolve(name + ext))
    : (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean).flatMap(dir => extensions.map(ext => path.join(dir, name + ext)));
  for (const candidate of candidates) if (await isFile(candidate)) return candidate;
  return null;
}

/**
 * Finds a program a person can start in a terminal of this computer. npm adds folders to FLUJO's PATH that no terminal
 * has, and FLUJO does not hear of a folder an installer adds while it runs.
 */
export function findInTerminal(command: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const folders = (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .filter(folder => !/node_modules[\\/]\.bin[\\/]?$/.test(folder));
  const added = [
    path.join(os.homedir(), '.local', 'bin'),
    ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
  ];
  return findProgram(command, { ...env, PATH: [...folders, ...added].join(path.delimiter) });
}

/**
 * Finds `command` the way a start without a shell does. On Windows that starts .com and .exe files only, so npm and
 * npx (.cmd files) are not found, and a program from the Microsoft Store is a link that only lstat can read.
 */
export async function findProgramWithoutShell(command: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (process.platform !== 'win32') return findProgram(command, env);
  const endings = ['.com', '.exe'];
  const names = endings.includes(path.extname(command).toLowerCase()) ? [command] : endings.map((ending) => command + ending);
  const folders = path.isAbsolute(command) ? [''] : (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const folder of folders) {
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (await fs.lstat(candidate).then((found) => !found.isDirectory(), () => false)) return candidate;
    }
  }
  return null;
}

const SCRIPT = /\.(?:m?js|cjs|ts|py|jar|exe|sh|ps1)$/i;

/** Plain words for every program or script the server would start that is not on this machine. */
export async function missingPrograms(config: MCPServerConfig): Promise<string[]> {
  const launch = config.transport === 'stdio'
    ? { command: config.command, args: config.args }
    : (config.transport === 'streamable' || config.transport === 'sse') && config.launch
      ? { command: config.launch.command, args: config.launch.args }
      : null;
  if (!launch?.command) return [];
  const missing: string[] = [];
  if (!(await findProgram(launch.command))) missing.push(`the program "${launch.command}"`);
  for (const arg of launch.args ?? []) {
    if (typeof arg === 'string' && path.isAbsolute(arg) && SCRIPT.test(arg) && !(await isFile(arg, false))) missing.push(`the file "${arg}"`);
  }
  return missing;
}
