// What a throwaway FLUJO started by flujo-drive costs the machine: whether the production build can be
// reused, and how much memory the instance's process tree holds (#1562).
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const MODES = ['dev', 'start'];
/** Folders and files `npm run build` turns into `.next` and the built-in tool servers. */
export const BUILD_INPUTS = [
  'src', 'public', 'mcp-servers', 'packages',
  'package.json', 'package-lock.json', 'next.config.mjs', 'tsconfig.json', 'postcss.config.mjs',
];
/** A dev instance holding more than this share of the machine's memory gets a note in doctor. */
export const MEMORY_SHARE = 1 / 5;

export function buildIdFile(root) {
  return path.join(root, '.next', 'BUILD_ID');
}

function hasBuildId(root) {
  try {
    return readFileSync(buildIdFile(root), 'utf8').trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Whether the production build in `root` can be reused: `missing` without `.next/BUILD_ID`,
 * `stale` when a build input changed after it (`newer` names one), else `current`.
 * `files` are the build inputs git knows about, tracked or new; `mtimeOf` returns a file's
 * modification time in milliseconds, or undefined for a file that is gone.
 */
export async function buildFreshness(root, { files, mtimeOf }) {
  if (!hasBuildId(root)) return { kind: 'missing' };
  const builtAt = await mtimeOf(buildIdFile(root));
  if (builtAt === undefined) return { kind: 'missing' };
  for (const file of files) {
    const changedAt = await mtimeOf(path.join(root, file));
    if (changedAt !== undefined && changedAt > builtAt) return { kind: 'stale', newer: file };
  }
  return { kind: 'current' };
}

/** The build inputs in this checkout that git tracks or would track. */
export async function buildInputFiles(root) {
  const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...BUILD_INPUTS], {
    cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  return stdout.split('\0').filter(Boolean);
}

export async function mtimeMs(file) {
  try {
    return (await stat(file)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Sums the memory of `rootPid` and every process below it. `rows` are { pid, ppid, bytes }. */
export function processTreeBytes(rows, rootPid) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row);
  }
  const own = rows.find((row) => row.pid === rootPid);
  if (!own) return undefined;
  let total = 0;
  const seen = new Set();
  const queue = [own];
  while (queue.length) {
    const row = queue.pop();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    total += row.bytes;
    queue.push(...(children.get(row.pid) ?? []));
  }
  return total;
}

/** Parses `ps -A -o pid= -o ppid= -o rss=` (resident memory in KiB). */
export function parsePs(text) {
  return text.split(/\r?\n/).map((line) => line.trim().split(/\s+/).map(Number))
    .filter((parts) => parts.length === 3 && parts.every(Number.isFinite))
    .map(([pid, ppid, kib]) => ({ pid, ppid, bytes: kib * 1024 }));
}

/** Parses the JSON of `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize`. */
export function parseCimProcesses(text) {
  const parsed = JSON.parse(text || '[]');
  return (Array.isArray(parsed) ? parsed : [parsed])
    .map((row) => ({ pid: Number(row.ProcessId), ppid: Number(row.ParentProcessId), bytes: Number(row.WorkingSetSize) }))
    .filter((row) => Number.isFinite(row.pid) && Number.isFinite(row.ppid) && Number.isFinite(row.bytes));
}

/** Every process with its parent and memory, or undefined when the system will not say. */
export async function readProcessTable(platform = process.platform) {
  try {
    if (platform === 'win32') {
      const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress';
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 120_000,
      });
      return parseCimProcesses(stdout);
    }
    const { stdout } = await run('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss='], { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    return parsePs(stdout);
  } catch {
    return undefined;
  }
}

export function gigabytes(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * The doctor line about memory, and a note when a dev instance has grown past MEMORY_SHARE of the
 * machine: dev mode keeps every page it compiled, so a long walk through FLUJO only grows.
 */
export function memoryReport({ bytes, mode = 'dev', total = os.totalmem(), free = os.freemem() }) {
  if (bytes === undefined) return { line: 'Memory: this computer would not say how much the instance uses.' };
  const line = `Memory: ${gigabytes(bytes)} (${mode === 'start' ? 'production build' : 'dev mode'}; this computer has ${gigabytes(total)}, ${gigabytes(free)} free)`;
  if (bytes <= total * MEMORY_SHARE) return { line };
  const share = Math.round((bytes / total) * 100);
  const note = mode === 'start'
    ? `This instance holds ${share}% of this computer's memory. Restart it with "stop" and "launch --mode start" if the computer slows down.`
    : `This dev instance holds ${share}% of this computer's memory and keeps every page it compiled. `
      + 'Restart it with "stop" and "launch", or use "launch --mode start" for checks that walk many pages.';
  return { line, note };
}
