import path from 'node:path';
import { stat } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type DiagnosticLogger = {
  debug(message: string, detail?: unknown): void;
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
};

function diagnostic(level: string, scope: string, message: string, detail?: unknown): void {
  const suffix = detail === undefined
    ? ''
    : ` ${detail instanceof Error ? detail.stack ?? detail.message : safeStringify(detail)}`;
  process.stderr.write(`[${scope}] ${level}: ${message}${suffix}\n`);
}

function safeStringify(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createLogger(scope: string): DiagnosticLogger {
  return {
    debug: (message, detail) => {
      if (process.env.FLUJO_MCP_DEBUG === '1') diagnostic('debug', scope, message, detail);
    },
    info: (message, detail) => diagnostic('info', scope, message, detail),
    warn: (message, detail) => diagnostic('warn', scope, message, detail),
    error: (message, detail) => diagnostic('error', scope, message, detail),
  };
}

export function getDataDir(): string {
  return path.resolve(process.env.FLUJO_DATA_DIR?.trim() || process.cwd());
}

/**
 * Declared under `capabilities.experimental` by a server that honours the
 * folders FLUJO sends with each call. FLUJO gives only such a server the whole
 * computer under "Auto"; an older or hand-edited copy is limited like any
 * other server.
 */
export const CALL_FOLDERS_CAPABILITY = 'io.flujo/call-folders';
export const CALL_FOLDERS_CAPABILITIES = { [CALL_FOLDERS_CAPABILITY]: { version: 1 } };
/** Declared beside it by the file server, which also honours `ownFilesOnly` below. */
export const OWN_FILES_CAPABILITY = 'io.flujo/own-files';
export const OWN_FILES_CAPABILITIES = { ...CALL_FOLDERS_CAPABILITIES, [OWN_FILES_CAPABILITY]: { version: 1 } };

/**
 * What FLUJO sends with one tool call as `_meta.flujo`: the calling chat's
 * project folder (`cwd`) and, when folder access is "Auto" and the chat has a
 * project, the folders the call is limited to (`roots`). `ownFilesOnly` marks a
 * call for somebody who may start no program on this computer: it changes files
 * in `roots`, but nothing that would start one.
 */
export interface CallFolders {
  projectDir?: string;
  roots?: string[];
  ownFilesOnly?: boolean;
}

const callFoldersContext = new AsyncLocalStorage<CallFolders>();

function absolutePathOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && path.isAbsolute(value.trim()) ? path.resolve(value.trim()) : undefined;
}

function flujoMetaOf(meta: unknown): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const flujo = (meta as Record<string, unknown>).flujo;
  return flujo && typeof flujo === 'object' ? flujo as Record<string, unknown> : undefined;
}

/**
 * The calling chat's project folder, sent by FLUJO as `_meta.flujo.cwd`. Only
 * absolute paths are accepted; anything else means "no project".
 */
export function projectDirOf(meta: unknown): string | undefined {
  return absolutePathOf(flujoMetaOf(meta)?.cwd);
}

/**
 * The folders one call is limited to, sent by FLUJO as `_meta.flujo.roots`.
 * They can only narrow the roots the server already has (see
 * `narrowToCallRoots`). Relative or blank entries are dropped; a list with no
 * usable entry means "no per-call limit".
 */
export function callRootsOf(meta: unknown): string[] | undefined {
  const raw = flujoMetaOf(meta)?.roots;
  if (!Array.isArray(raw)) return undefined;
  const roots = Array.from(new Set(raw.map(absolutePathOf).filter((root): root is string => root !== undefined)));
  return roots.length > 0 ? roots : undefined;
}

/** The project folder and per-call roots FLUJO sent with a tool call. */
export function callFoldersOf(meta: unknown): CallFolders {
  return { projectDir: projectDirOf(meta), roots: callRootsOf(meta), ownFilesOnly: flujoMetaOf(meta)?.ownFilesOnly === true };
}

/** Run one tool call with the folders FLUJO sent for it. */
export function runWithCallFolders<T>(folders: CallFolders, fn: () => T): T {
  return callFoldersContext.run(folders, fn);
}

/** Run one tool call with the chat's project folder as its working base. */
export function runWithProjectDir<T>(projectDir: string | undefined, fn: () => T): T {
  return runWithCallFolders({ projectDir }, fn);
}

/** The project folder of the tool call in progress, if FLUJO sent one. */
export function currentProjectDir(): string | undefined {
  return callFoldersContext.getStore()?.projectDir;
}

/** Whether the call in progress is for somebody who may start no program on this computer. */
export function isForOwnFilesOnly(): boolean {
  return callFoldersContext.getStore()?.ownFilesOnly === true;
}

/**
 * Limit `roots` to the folders the call in progress was given: the overlap of
 * both lists, so a per-call folder can never widen access. With no overlap
 * the call gets `fallback`: the operator ceiling when one is set (what the
 * same folders would give as configured roots), else nothing at all. A call
 * for somebody's own files never gets more than those.
 */
export function narrowToCallRoots(roots: readonly string[], fallback: readonly string[] = []): string[] {
  const callRoots = callFoldersContext.getStore()?.roots;
  if (!callRoots) return [...roots];
  const overlap = [
    ...callRoots.filter((candidate) => roots.some((root) => isInside(root, candidate))),
    ...roots.filter((root) => callRoots.some((candidate) => isInside(candidate, root))),
  ];
  const narrowed = Array.from(new Set(overlap));
  return narrowed.length > 0 || isForOwnFilesOnly() ? narrowed : [...fallback];
}

/** What a tool says when the chat's folder lies outside the folders it may use. */
export function projectDirOutsideRootsMessage(projectDir: string, roots: readonly string[]): string {
  return `This chat's folder "${projectDir}" is outside the folders this server may use `
    + `(${roots.join(', ') || 'none'}). Pass an absolute path inside them, or ask the user to pick `
    + 'another folder with the project button under the chat input or to change Settings → Folder access.';
}

/**
 * Where a tool call starts and resolves relative paths: the calling chat's
 * folder, else the data dir when it lies inside the roots, else the first
 * root. A chat folder outside the roots is refused rather than swapped for
 * another folder, so a command never runs in a checkout the chat did not pick.
 */
export function workingBaseDir(roots: readonly string[], dataDir: string = getDataDir()): string {
  const projectDir = currentProjectDir();
  if (projectDir) {
    if (roots.some((root) => isInside(root, projectDir))) return projectDir;
    throw new Error(projectDirOutsideRootsMessage(projectDir, roots));
  }
  if (roots.length === 0 || roots.some((root) => isInside(root, dataDir))) return dataDir;
  return roots[0];
}

/** What a tool says when the chat's project folder is gone. */
export function missingProjectDirMessage(projectDir: string): string {
  return `This chat's project folder "${projectDir}" cannot be found: it was deleted or renamed, `
    + 'or its drive is not connected. Ask the user to pick another folder with the project button '
    + 'under the chat input, or to reconnect the drive.';
}

/**
 * Fail a tool call that would start in the chat's project folder when that
 * folder is gone, naming the folder. Otherwise the call fails later on a side
 * effect (`spawn powershell ENOENT`) or quietly works in the data dir.
 */
export async function assertProjectDirAvailable(): Promise<void> {
  const projectDir = currentProjectDir();
  if (!projectDir) return;
  try {
    if ((await stat(projectDir)).isDirectory()) return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return;
  }
  throw new Error(missingProjectDirMessage(projectDir));
}

export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function envRoots(envVarNames: string | string[]): string[] | null {
  const names = Array.isArray(envVarNames) ? envVarNames : [envVarNames];
  for (const name of names) {
    const raw = process.env[name];
    if (!raw?.trim()) continue;
    const roots = raw.split(path.delimiter).map((root) => root.trim()).filter(Boolean).map((root) => path.resolve(root));
    if (roots.length > 0) return roots;
  }
  return null;
}

export type RootsProvider = () => Promise<Array<{ uri: string }>>;
let rootsProvider: RootsProvider | undefined;

export function configureRootsProvider(provider: RootsProvider | undefined): void {
  rootsProvider = provider;
}

async function clientRoots(dataDir: string): Promise<string[]> {
  if (!rootsProvider) return [];
  try {
    const roots = await rootsProvider();
    const resolved: string[] = [];
    for (const root of roots) {
      const raw = root?.uri?.trim();
      if (!raw) continue;
      if (raw.startsWith('file://')) {
        try {
          resolved.push(path.resolve(fileURLToPath(raw)));
        } catch {
          // Ignore malformed roots supplied by the client.
        }
      } else {
        resolved.push(path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(dataDir, raw));
      }
    }
    return Array.from(new Set(resolved));
  } catch (error) {
    createLogger('mcp-shared/roots').debug('Client does not expose roots/list', error);
    return [];
  }
}

export async function loadEffectiveRoots(
  _serverName: string,
  envVarNames: string | string[],
  _callerNodeId?: string,
): Promise<string[]> {
  const dataDir = getDataDir();
  const ceiling = envRoots(envVarNames);
  const configured = await clientRoots(dataDir);
  if (!ceiling) return narrowToCallRoots(configured.length > 0 ? configured : [dataDir]);
  const confined = configured.filter((candidate) => ceiling.some((root) => isInside(root, candidate)));
  return narrowToCallRoots(confined.length > 0 ? confined : ceiling, ceiling);
}

/**
 * The returned function drops the pending SIGKILL once nothing of the group is
 * left. A shell often ends before the programs it started, so its own exit is
 * not enough.
 */
export function killProcessTree(child: ChildProcess, graceMs = 2000): () => void {
  const pid = child.pid;
  if (pid === undefined) return () => undefined;
  if (process.platform === 'win32') {
    // Windows may already have given an ended child's id to another program.
    if (typeof child.exitCode === 'number' || child.signalCode) return () => undefined;
    try {
      // Wait for taskkill itself so the tree-termination request is complete.
      // Node may publish the child's close event later; callers that must
      // synchronize observable liveness use killProcessTreeAndWait below.
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: Math.max(graceMs, 5_000),
        windowsHide: true,
      });
    } catch {
      // The target is already gone or taskkill could not be started.
    }
    return () => undefined;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // The group is already gone.
  }
  const escalation = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // The group is already gone.
    }
  }, graceMs);
  escalation.unref?.();
  return () => { if (!isProcessGroupAlive(pid)) clearTimeout(escalation); };
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export interface ProcessTreeTerminationResult {
  pid?: number;
  /** True only after the ChildProcess close event has been observed. */
  exited: boolean;
  durationMs: number;
}

/**
 * Terminate a process tree and wait for Node to observe the tracked child as
 * closed. On Windows, synchronous taskkill completion is not sufficient: the
 * child close event (and inherited stdio handle release) can arrive later under
 * load. Subscribe before requesting termination so that transition cannot be
 * missed, then bound the final observation wait.
 */
export async function killProcessTreeAndWait(
  child: ChildProcess,
  graceMs = 2_000,
  finalWaitMs = 5_000,
): Promise<ProcessTreeTerminationResult> {
  const startedAt = Date.now();
  const pid = child.pid;
  if (pid === undefined) {
    return { pid, exited: false, durationMs: Date.now() - startedAt };
  }

  let closeObserved = false;
  let resolveClose: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  const onClose = () => {
    closeObserved = true;
    resolveClose?.();
  };
  child.once('close', onClose);

  let cancelEscalation: () => void = () => undefined;
  try {
    cancelEscalation = killProcessTree(child, graceMs);
  } catch {
    child.removeListener('close', onClose);
    return { pid, exited: false, durationMs: Date.now() - startedAt };
  }

  // Windows taskkill already force-terminates the tree. POSIX may need the
  // grace interval before killProcessTree escalates from SIGTERM to SIGKILL.
  const observationMs = Math.max(0, finalWaitMs)
    + (process.platform === 'win32' ? 0 : Math.max(0, graceMs));
  const deadline = startedAt + observationMs;
  // On a busy Windows PC the close event can arrive after one observation
  // window, and a descendant started while taskkill walked the tree survives
  // it. Ask again and keep waiting a bounded number of windows instead of
  // reporting a live session after the first one.
  const windows = process.platform === 'win32' ? 3 : 1;
  for (let window = 0; window < windows && !closeObserved; window++) {
    if (window > 0) {
      try { killProcessTree(child, graceMs); } catch { /* Keep observing the original request. */ }
    }
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      closed,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, observationMs);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
  }
  if (!closeObserved) child.removeListener('close', onClose);

  // On POSIX, a shell that already exited lets Node emit "close" as soon as
  // background children release stdio pipes during exit, before the kernel
  // finishes reaping them (or if a child closed stdio while still running).
  // Wait until the process group is empty before cancelling SIGKILL escalation
  // or reporting the tree as exited.
  let groupGone = true;
  if (closeObserved && process.platform !== 'win32') {
    while (isProcessGroupAlive(pid) && Date.now() < deadline) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise<void>((resolve) => { setTimeout(resolve, Math.min(10, remaining)); });
    }
    groupGone = !isProcessGroupAlive(pid);
  }
  cancelEscalation();

  return { pid, exited: closeObserved && groupGone, durationMs: Date.now() - startedAt };
}
