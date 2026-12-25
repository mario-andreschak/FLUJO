// What a throwaway FLUJO started by flujo-drive costs the machine: whether the production build can be
// reused, and how much memory the instance's process tree holds (#1562).
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const MODES = ['dev', 'start'];
/** Folders and files `npm run build` turns into the build folder and the built-in tool servers. */
export const BUILD_INPUTS = [
  'src', 'bin', 'public', 'mcp-servers', 'packages',
  'package.json', 'package-lock.json', 'next.config.mjs', 'tsconfig.json', 'tsconfig.build.json', 'postcss.config.mjs',
];
/** A dev instance holding more than this share of the machine's memory gets a note in doctor. */
export const MEMORY_SHARE = 1 / 5;
const BUILD_RECORD = 'flujo-drive-build.json';

/** The folder Next.js builds into: next.config.mjs reads FLUJO_NEXT_DIST_DIR. */
export function distDir(root, env = process.env) {
  return path.resolve(root, env.FLUJO_NEXT_DIST_DIR || '.next');
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** One hash over every build input's path, size and modification time; a deleted input changes it too. */
export async function inputFingerprint(root, files, statOf) {
  const hash = createHash('sha256');
  for (const file of [...files].sort()) {
    const info = await statOf(path.join(root, file));
    hash.update(`${file}\0${info ? `${info.size}\0${info.mtimeMs}` : 'gone'}\n`);
  }
  return hash.digest('hex');
}

/**
 * Whether the production build can be reused: `missing` without BUILD_ID, `current` when the inputs
 * still match the fingerprint taken just before flujo-drive built it, `stale` otherwise. A build
 * made by hand has no fingerprint; then any input newer than its BUILD_ID makes it stale (`newer`).
 */
export async function buildFreshness(root, { files, statOf, env = process.env }) {
  const dist = distDir(root, env);
  if (!readText(path.join(dist, 'BUILD_ID'))?.trim()) return { kind: 'missing' };
  let recorded;
  try { recorded = JSON.parse(readText(path.join(dist, BUILD_RECORD)) ?? 'null')?.fingerprint; } catch { recorded = undefined; }
  if (typeof recorded === 'string') {
    return recorded === await inputFingerprint(root, files, statOf) ? { kind: 'current' } : { kind: 'stale' };
  }
  const builtAt = (await statOf(path.join(dist, 'BUILD_ID')))?.mtimeMs;
  for (const file of files) {
    const changedAt = (await statOf(path.join(root, file)))?.mtimeMs;
    if (changedAt !== undefined && changedAt > builtAt) return { kind: 'stale', newer: file };
  }
  return { kind: 'current' };
}

/** Remembers the inputs a finished build was made from (their fingerprint from before it started). */
export function recordBuild(root, fingerprint, env = process.env) {
  writeFileSync(path.join(distDir(root, env), BUILD_RECORD), `${JSON.stringify({ fingerprint })}\n`);
}

const LOCK_HEARTBEAT_MS = 30_000;

/** Moves an abandoned lock out of the way; puts it back when it turns out someone just took it. */
function takeOverLock(lockFile, seen) {
  const aside = `${lockFile}.${process.pid}.${randomUUID()}`;
  try {
    renameSync(lockFile, aside);
  } catch {
    return;
  }
  if (readText(aside) !== seen) {
    try { linkSync(aside, lockFile); } catch { /* the path was taken again meanwhile */ }
  }
  try { unlinkSync(aside); } catch { /* already gone */ }
}

/**
 * Runs `fn` while holding the build lock of this checkout, so two launches never build into the same
 * folder at once. The holder touches the lock every heartbeat; a lock whose process is gone, or that
 * has not been touched for four heartbeats (a reused process id), is taken over. A live one is waited for.
 * A launch that got the lock looks again after `settleMs`: a takeover running at the same moment can
 * hand the lock to a third launch, and then the one no longer named in it waits instead.
 */
export async function withBuildLock(lockFile, fn, { isAlive, log, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  now = () => Date.now(), heartbeatMs = LOCK_HEARTBEAT_MS, settleMs = 1_000 }) {
  const token = `${process.pid} ${randomUUID()}`;
  let told = false;
  for (;;) {
    try {
      writeFileSync(lockFile, token, { flag: 'wx' });
      await wait(settleMs);
      if (readText(lockFile) === token) break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const seen = readText(lockFile);
      if (seen === token) {
        await wait(settleMs);
        if (readText(lockFile) === token) break;
        continue;
      }
      let touchedAt;
      try { touchedAt = statSync(lockFile).mtimeMs; } catch { continue; }
      const holder = Number(seen?.split(' ')[0]);
      if (!Number.isInteger(holder) || holder <= 0 || !isAlive(holder) || now() - touchedAt > heartbeatMs * 4) {
        takeOverLock(lockFile, seen);
        continue;
      }
      if (!told) log(`Another launch is building this checkout (pid ${holder}); waiting for it to finish.`);
      told = true;
      await wait(5_000);
    }
  }
  const heartbeat = setInterval(() => {
    try { utimesSync(lockFile, new Date(), new Date()); } catch { /* released or taken over */ }
  }, heartbeatMs);
  heartbeat.unref();
  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    if (readText(lockFile) === token) {
      try { unlinkSync(lockFile); } catch { /* already gone */ }
    }
  }
}

/** Every file and folder under `dir`, deepest included; nothing when it does not exist. */
export async function* pathsUnder(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    yield full;
    if (entry.isDirectory()) yield* pathsUnder(full);
  }
}

/**
 * Whether a build someone started by hand is still writing the build folder: no BUILD_ID yet, and
 * something anywhere in the folder changed within the last `quietMs`. A folder's own time only moves
 * when an entry directly inside it comes or goes, so the deep cache files are looked at too.
 */
export async function buildInProgress(root, { statOf, list = pathsUnder, now = Date.now(), quietMs = 2 * 60_000, env = process.env }) {
  const dist = distDir(root, env);
  if ((await statOf(path.join(dist, 'BUILD_ID'))) !== undefined) return false;
  const recent = async (file) => {
    const changedAt = (await statOf(file))?.mtimeMs;
    return changedAt !== undefined && now - changedAt < quietMs;
  };
  if (await recent(dist)) return true;
  for await (const file of list(dist)) {
    if (await recent(file)) return true;
  }
  return false;
}

/** The build inputs in this checkout that git tracks or would track. */
export async function buildInputFiles(root) {
  const { stdout } = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...BUILD_INPUTS], {
    cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  return stdout.split('\0').filter(Boolean);
}

export async function fileStat(file) {
  try {
    const info = await stat(file);
    return { mtimeMs: info.mtimeMs, size: info.size };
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

/**
 * Parses the JSON of `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PrivatePageCount`: the memory
 * each process holds on its own, which Windows does not trim under pressure the way it trims the working set.
 */
export function parseCimProcesses(text) {
  const parsed = JSON.parse(text || '[]');
  return (Array.isArray(parsed) ? parsed : [parsed])
    .map((row) => ({ pid: Number(row.ProcessId), ppid: Number(row.ParentProcessId), bytes: Number(row.PrivatePageCount) }))
    .filter((row) => Number.isFinite(row.pid) && Number.isFinite(row.ppid) && Number.isFinite(row.bytes));
}

/** Every process with its parent and memory, or undefined when the system will not say. */
export async function readProcessTable(platform = process.platform) {
  try {
    if (platform === 'win32') {
      const script = String.raw`CimCmdlets\Get-CimInstance Win32_Process | Microsoft.PowerShell.Utility\Select-Object ProcessId,ParentProcessId,PrivatePageCount | Microsoft.PowerShell.Utility\ConvertTo-Json -Compress`;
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
