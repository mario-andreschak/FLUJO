import { freeName } from '@/shared/apiNames';
import path from 'path';
import fs from 'fs/promises';
import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import { StorageKey } from '@/shared/types/storage';
import { getDataDir } from './paths';
import { replaceFileWithRetry, retryTransientFileOperation } from './transientFileRetry';
import { SharedFreshChecks } from './sharedFreshCheck';
import { forgetCachedWorkspace } from './workspaceCaches';
import { canonicalRealpath } from './realpath';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import type { ProblemValues } from '@/shared/refusal';

/**
 * Workspaces (#406) — a logical namespace *beneath* the existing FLUJO data root.
 *
 * The on-disk layout is:
 *
 *   <FLUJO_DATA_DIR or app root>/          <- getDataDir(), the "parent root"
 *     workspaces/
 *       default-workspace/
 *         db/
 *         mcp-servers/
 *         userdata/
 *         snapshots/, screenshots/, recordings/
 *         browser-profile/, bash-utils/, artifacts/
 *       <other-workspace>/
 *         db/
 *         mcp-servers/
 *         userdata/
 *         snapshots/, screenshots/, recordings/
 *         browser-profile/, bash-utils/, artifacts/
 *
 * `FLUJO_DATA_DIR` keeps its existing meaning (the parent root) so Docker/npx
 * installs are unaffected; only the *inner* layout gains one extra level.
 *
 * Two rules keep this safe against the classic multi-tenant bugs:
 *
 *  1. A workspace is an **identifier**, never a path. Names are validated against
 *     a conservative allowlist and the resolved directory is containment-checked
 *     against `workspaces/`, so no caller-supplied string can escape the root.
 *  2. The selected workspace is carried in an `AsyncLocalStorage` context, not in
 *     a mutable module-global. Two concurrent requests for different workspaces
 *     therefore resolve to distinct trees without either one "winning" and making
 *     the process sticky to whichever workspace was resolved first.
 */

export const DEFAULT_WORKSPACE = 'default-workspace';

/**
 * Conservative allowlist: must start alphanumeric, then alphanumerics, `_` or `-`,
 * 1..64 characters total. This rejects (by construction) empty values, `.`, `..`,
 * `/`, `\`, drive letters, UNC prefixes, control characters, whitespace, and the
 * `%2e%2e` family — a percent sign is simply not in the allowlist.
 */
export const WORKSPACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Windows reserves these basenames even below an ordinary directory. */
const WINDOWS_RESERVED_WORKSPACE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Every top-level runtime subtree owned by a workspace. */
export const WORKSPACE_SUBTREES = [
  'db',
  'mcp-servers',
  'userdata',
  'snapshots',
  'screenshots',
  'recordings',
  'browser-profile',
  'bash-utils',
  'artifacts',
] as const;
export type WorkspaceSubtree = (typeof WORKSPACE_SUBTREES)[number];

/**
 * Thrown for a syntactically invalid workspace name. Routes translate this into
 * an HTTP 400 — as opposed to an unknown-but-valid name, which is a 404, and a
 * genuine filesystem failure, which is a 500.
 */
export class InvalidWorkspaceNameError extends Error {
  readonly code = 'INVALID_WORKSPACE_NAME';
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `Invalid workspace name: ${JSON.stringify(value)}. ` +
        'Workspace names must match /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/ ' +
        'and must not be a reserved Windows device name.',
    );
    this.name = 'InvalidWorkspaceNameError';
    this.value = value;
  }
}

export function isValidWorkspaceName(value: unknown): value is string {
  return typeof value === 'string'
    && WORKSPACE_NAME_PATTERN.test(value)
    && !WINDOWS_RESERVED_WORKSPACE_NAME.test(value);
}

/** Validate and return the name, or throw {@link InvalidWorkspaceNameError}. */
export function assertValidWorkspaceName(value: unknown): string {
  if (!isValidWorkspaceName(value)) throw new InvalidWorkspaceNameError(value);
  return value;
}

/**
 * Resolve an *optional* caller-supplied workspace to a validated name.
 * `undefined`, `null` and `''` all mean "the caller did not choose" and select
 * the default workspace — this is what keeps every pre-#406 caller working.
 * Anything else must be a syntactically valid name.
 */
export function normalizeWorkspaceName(value: unknown): string {
  if (value === undefined || value === null) return DEFAULT_WORKSPACE;
  if (typeof value === 'string' && value.trim() === '') return DEFAULT_WORKSPACE;
  return assertValidWorkspaceName(value);
}

/** `<data root>/workspaces` — the only place workspace trees may live. */
export function getWorkspacesDir(): string {
  const dataDir = getDataDir();
  if (workspacesDirFor?.dataDir !== dataDir) workspacesDirFor = { dataDir, dir: path.join(dataDir, 'workspaces') };
  return workspacesDirFor.dir;
}
let workspacesDirFor: { dataDir: string; dir: string } | undefined;

/**
 * `<data root>/workspaces/<name>`, validated *and* containment-checked. The
 * second check is redundant given the allowlist, but it is cheap and it means a
 * future loosening of the pattern cannot silently become a traversal bug.
 * Every storage path is built from it, so a checked result is remembered for
 * its root and name (#757).
 */
export function getWorkspaceDir(workspace?: string): string {
  const root = getWorkspacesDir();
  if (checkedWorkspaceDirs?.root !== root) checkedWorkspaceDirs = { root, dirs: new Map() };
  const known = checkedWorkspaceDirs.dirs.get(workspace);
  if (known !== undefined) return known;
  const name = normalizeWorkspaceName(workspace);
  const resolved = path.resolve(root, name);
  const rel = path.relative(root, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new InvalidWorkspaceNameError(workspace);
  }
  if (checkedWorkspaceDirs.dirs.size >= CHECKED_WORKSPACE_DIRS) checkedWorkspaceDirs.dirs.clear();
  checkedWorkspaceDirs.dirs.set(workspace, resolved);
  return resolved;
}
/** Only names that passed the check enter; more workspaces than this simply start over. */
const CHECKED_WORKSPACE_DIRS = 1024;
let checkedWorkspaceDirs: { root: string; dirs: Map<string | undefined, string> } | undefined;

/**
 * The data root *for the selected workspace*. This is the drop-in replacement for
 * `getDataDir()` at every call site that builds a path to workspace-owned data
 * (all entries in WORKSPACE_SUBTREES and everything derived from them). Call sites
 * that mean "the FLUJO installation root" must keep using `getDataDir()`.
 */
export function getWorkspaceDataDir(workspace?: string): string {
  return getWorkspaceDir(workspace ?? getCurrentWorkspace());
}

export function getWorkspaceDbDir(workspace?: string): string {
  return path.join(getWorkspaceDataDir(workspace), 'db');
}

/**
 * Remap an absolute path persisted before workspaces when the migration state
 * proves that its legacy owner moved into the default workspace. Ambiguous or
 * explicitly external paths are returned unchanged.
 */
export async function remapLegacyDefaultWorkspacePath(
  candidate: string,
  subtree: WorkspaceSubtree,
): Promise<string> {
  if (
    typeof candidate !== 'string'
    || !path.isAbsolute(candidate)
    || getCurrentWorkspace() !== DEFAULT_WORKSPACE
  ) return candidate;

  const legacyRoot = path.join(getDataDir(), subtree);
  const relative = path.relative(legacyRoot, candidate);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return candidate;

  const [owner] = relative.split(path.sep);
  if (!owner) return candidate;
  const legacyOwner = path.join(legacyRoot, owner);
  const migratedOwner = path.join(getWorkspaceDataDir(DEFAULT_WORKSPACE), subtree, owner);
  let legacyOwnerHasAuthority = false;
  try {
    const stat = await fs.lstat(legacyOwner);
    // A retained EBUSY/EXDEV mount can remain as an empty real directory. Any
    // other surviving object is still authoritative and therefore ambiguous.
    legacyOwnerHasAuthority = !stat.isDirectory()
      || stat.isSymbolicLink()
      || (await fs.readdir(legacyOwner)).length > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') legacyOwnerHasAuthority = true;
  }
  let migratedOwnerIsSafe = false;
  try {
    const stat = await fs.lstat(migratedOwner);
    migratedOwnerIsSafe = !stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile());
  } catch {
    migratedOwnerIsSafe = false;
  }
  if (legacyOwnerHasAuthority || !migratedOwnerIsSafe) return candidate;
  return path.join(getWorkspaceDataDir(DEFAULT_WORKSPACE), subtree, relative);
}

/** Remap complete path-bearing config values without parsing shell commands. */
export async function remapLegacyDefaultWorkspaceReference(
  candidate: string,
  subtree: WorkspaceSubtree,
): Promise<string> {
  const direct = await remapLegacyDefaultWorkspacePath(candidate, subtree);
  if (direct !== candidate) return direct;

  if (/^\s*file:/i.test(candidate)) {
    try {
      const url = new URL(candidate);
      const originalPath = fileURLToPath(url);
      const remappedPath = await remapLegacyDefaultWorkspacePath(originalPath, subtree);
      if (remappedPath !== originalPath) {
        const remappedUrl = pathToFileURL(remappedPath);
        remappedUrl.search = url.search;
        remappedUrl.hash = url.hash;
        return remappedUrl.href;
      }
    } catch {
      // Not a complete URL; it may still be a flag assignment below.
    }
  }

  const equals = candidate.indexOf('=');
  if (equals <= 0 || equals === candidate.length - 1) return candidate;
  const prefix = candidate.slice(0, equals + 1);
  let value = candidate.slice(equals + 1);
  let quote = '';
  if (
    value.length >= 2
    && (value[0] === '"' || value[0] === "'")
    && value.at(-1) === value[0]
  ) {
    quote = value[0];
    value = value.slice(1, -1);
  }
  const remappedValue = await remapLegacyDefaultWorkspaceReference(value, subtree);
  return remappedValue === value
    ? candidate
    : `${prefix}${quote}${remappedValue}${quote}`;
}

/**
 * The ambient workspace for the current async execution context.
 *
 * Stored on `globalThis` because Next.js can evaluate a module more than once
 * (route bundles, hot reload, instrumentation); a second `AsyncLocalStorage`
 * instance would silently lose the context established by the first.
 */
declare global {
  var __flujo_workspace_als: AsyncLocalStorage<string> | undefined;
}

function store(): AsyncLocalStorage<string> {
  if (!global.__flujo_workspace_als) {
    global.__flujo_workspace_als = new AsyncLocalStorage<string>();
  }
  return global.__flujo_workspace_als;
}

/**
 * The workspace selected for the current request/task, or `default-workspace`
 * outside of any workspace context (startup, background jobs, plain scripts).
 */
export function getCurrentWorkspace(): string {
  const current = store().getStore();
  return current && isValidWorkspaceName(current) ? current : DEFAULT_WORKSPACE;
}

/**
 * Run `fn` with `workspace` as the ambient selection. Everything awaited inside —
 * including detached-but-awaited service calls — sees the same workspace, and
 * nothing outside is affected. Validates first, so an invalid name can never be
 * installed as a context.
 */
export function runWithWorkspace<T>(workspace: string | undefined, fn: () => T): T {
  const name = normalizeWorkspaceName(workspace);
  return store().run(name, fn);
}

/**
 * Bind `fn` to the *currently* selected workspace, so a callback that escapes the
 * request context (a timer, an event-bus listener, a queued job) keeps operating
 * on the workspace it was created for instead of falling back to the default.
 */
export function bindToCurrentWorkspace<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  const workspace = getCurrentWorkspace();
  return (...args: A) => runWithWorkspace(workspace, () => fn(...args));
}

/**
 * A cache key prefix for the selected workspace. Every process-wide cache, write
 * chain or registry keyed by an id that is only unique *within* a workspace
 * (conversation id, MCP server name, KV scope, ...) must include this, otherwise
 * workspace A can serve workspace B's cached value.
 */
export function workspaceCacheKey(...parts: string[]): string {
  return [getCurrentWorkspace(), ...parts].join('\u0000');
}

/**
 * Deterministic tab colors. Derived from the name so no mutable colour metadata
 * store is needed (#406 does not ask for one) and so a workspace keeps its colour
 * across restarts, machines and browsers.
 */
export const WORKSPACE_COLORS = [
  '#6656E8',
  '#10A8C3',
  '#2E9E5B',
  '#D2761B',
  '#C2417E',
  '#7A57C9',
  '#1F86D0',
  '#B4453A',
] as const;

export function workspaceColorIndex(workspace: string): number {
  // FNV-1a: tiny, stable across platforms, and good enough for palette spread.
  let hash = 0x811c9dc5;
  for (let i = 0; i < workspace.length; i++) {
    hash ^= workspace.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % WORKSPACE_COLORS.length;
}

export function workspaceColor(workspace: string): string {
  if (workspace === DEFAULT_WORKSPACE) return WORKSPACE_COLORS[0];
  return WORKSPACE_COLORS[workspaceColorIndex(workspace)];
}

export interface WorkspaceInfo {
  /** The workspace's folder: the stable name that links, programs and access records use. */
  name: string;
  /** The person's name for it, when that differs from `name`. */
  title?: string;
  color: string;
  isDefault: boolean;
  /**
   * The workspace's projects: backend filesystem folders automatically exposed
   * to every MCP server.
   */
  roots: string[];
  /** The project new chats start in (one of `roots`), if any. */
  activeProject?: string;
}

export const WORKSPACE_METADATA_FILE = '.workspace.json';
const MAX_WORKSPACE_ROOTS = 64;

export type WorkspaceMutationErrorCode =
  | 'WORKSPACE_ALREADY_EXISTS'
  | 'WORKSPACE_NOT_FOUND'
  | 'DEFAULT_WORKSPACE_PROTECTED'
  | 'WORKSPACE_NAME_REQUIRED'
  | 'WORKSPACE_INVALID_ROOTS'
  | 'folder-not-here'
  | 'folder-not-allowed';

/** A user-actionable conflict raised by workspace management operations. */
export class WorkspaceMutationError extends Error {
  constructor(
    readonly code: WorkspaceMutationErrorCode,
    message: string,
    readonly values?: ProblemValues,
  ) {
    super(message);
    this.name = 'WorkspaceMutationError';
  }
}

function normalizeWorkspaceRoots(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, MAX_WORKSPACE_ROOTS)) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > 4096 || !path.isAbsolute(trimmed)) continue;
    const normalized = path.normalize(trimmed);
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(normalized);
  }
  return roots;
}

/** Validate and normalize a workspace roots request without mutating storage. */
export function assertWorkspaceRoots(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new WorkspaceMutationError('WORKSPACE_INVALID_ROOTS', 'Workspace folders must be a list.');
  }
  const normalized = normalizeWorkspaceRoots(value);
  if (normalized.length !== value.length) {
    throw new WorkspaceMutationError(
      'WORKSPACE_INVALID_ROOTS',
      'Workspace folders must be unique absolute filesystem paths.',
    );
  }
  return normalized;
}

/**
 * The raw `.workspace.json` record. This module owns `roots`; the project service
 * (backend/services/projects) keeps its own fields beside it, so every writer
 * must preserve fields it does not understand.
 */
export type WorkspaceMetadata = Record<string, unknown>;

async function readWorkspaceMetadataFile(dir: string): Promise<WorkspaceMetadata> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(dir, WORKSPACE_METADATA_FILE), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as WorkspaceMetadata : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/** Read the whole metadata record of a workspace (the current one by default). */
export async function readWorkspaceMetadata(workspace?: string): Promise<WorkspaceMetadata> {
  const name = normalizeWorkspaceName(workspace ?? getCurrentWorkspace());
  return readWorkspaceMetadataFile(getWorkspaceDir(name));
}

// Process-global like the mutation gates: Next request and execution bundles
// each evaluate this module, and every copy must share one queue per workspace.
const metadataHost = globalThis as typeof globalThis & {
  __flujoWorkspaceMetadataWritesV1?: Map<string, Promise<unknown>>;
};
const metadataWrites = metadataHost.__flujoWorkspaceMetadataWritesV1 ??= new Map();

/**
 * The current record for a write. An unreadable (corrupt) file starts over
 * from an empty record, as the roots editor always did, so saving the
 * workspace repairs it instead of every write failing forever.
 */
async function readWorkspaceMetadataForWrite(dir: string): Promise<WorkspaceMetadata> {
  try {
    return await readWorkspaceMetadataFile(dir);
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

/**
 * Serialized read-modify-write of a workspace's metadata. Writes are atomic
 * (temporary file + rename), queued per workspace so the roots editor and
 * project bindings never overwrite each other's concurrent changes, and
 * admitted through the workspace mutation gate so a snapshot export never
 * observes the file mid-replacement. A `mutate` that returns `current`
 * unchanged writes nothing.
 */
export async function updateWorkspaceMetadata(
  workspace: string,
  mutate: (current: WorkspaceMetadata) => WorkspaceMetadata,
): Promise<WorkspaceMetadata> {
  const name = assertValidWorkspaceName(workspace);
  return oneAfterTheOther(metadataWrites, name, async () => {
    const { withWorkspaceMutation } = await import('@/backend/services/workspace/workspaceMutationGate');
    return withWorkspaceMutation(async () => {
      const dir = await resolveManagedWorkspace(name);
      const current = await readWorkspaceMetadataForWrite(dir);
      const next = mutate(current);
      if (next === current) return current;
      const target = path.join(dir, WORKSPACE_METADATA_FILE);
      const temporary = path.join(dir, `${WORKSPACE_METADATA_FILE}.${process.pid}.${randomUUID()}.tmp`);
      await fs.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      try {
        await replaceFileWithRetry(temporary, target, { label: 'workspace-metadata-replace' });
      } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
      }
      const { tellStoredChange } = await import('./storage/storedChanges');
      runWithWorkspace(name, () => tellStoredChange(WORKSPACE_METADATA_FILE));
      return next;
    }, name);
  });
}

/** Read the workspace-level folders inherited by every MCP server at runtime. */
export async function loadWorkspaceRoots(workspace?: string): Promise<string[]> {
  const metadata = await readWorkspaceMetadata(workspace);
  return assertWorkspaceRoots(metadata.roots ?? []);
}

/**
 * The project new chats start in, only when one was explicitly chosen and is
 * still a root. There is deliberately no fallback to the first root: existing
 * workspaces keep the data directory as the default working folder until the
 * user picks a project.
 */
export function activeProjectOf(metadata: WorkspaceMetadata, roots: string[]): string | undefined {
  const stored = typeof metadata.activeProject === 'string' ? metadata.activeProject : undefined;
  return stored === undefined ? undefined : roots.find(root => sameFilesystemPath(root, stored));
}

/** Path equality with Windows' case-insensitive filesystem semantics. */
export function sameFilesystemPath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function workspaceInfo(name: string): Promise<WorkspaceInfo> {
  const metadata = await readWorkspaceMetadata(name);
  const roots = assertWorkspaceRoots(metadata.roots ?? []);
  const { title } = metadata;
  return {
    name,
    ...(typeof title === 'string' && title ? { title } : {}),
    color: workspaceColor(name),
    isDefault: name === DEFAULT_WORKSPACE,
    roots,
    activeProject: activeProjectOf(metadata, roots),
  };
}

/**
 * Enumerate the workspaces that actually exist on disk.
 *
 * Entries that are not directories, or whose names fail validation, are ignored
 * rather than reported — a stray file or a hand-created `../evil` style name must
 * never become a selectable workspace. Symlinked entries are resolved and
 * containment-checked so a symlink cannot smuggle in an out-of-tree directory.
 * `default-workspace` is always included, even before it has been created, so the
 * UI always has a valid selection.
 */
export async function listWorkspaces(): Promise<WorkspaceInfo[]> {
  return Promise.all((await readWorkspaceNames()).map(workspaceInfo));
}

/** Each change puts it away, so a look that began before the change writes its old list where nobody reads it. */
const knownNames = globalThis as typeof globalThis & { __flujo_workspace_names?: { last?: { root: string; names: string[] } } };

/**
 * The workspaces as they were at the last look at the disk, for jobs that ask every minute.
 * FLUJO's own changes to the workspaces make the next call look again.
 */
export async function listKnownWorkspaceNames(): Promise<string[]> {
  const known = knownNames.__flujo_workspace_names?.last;
  return known?.root === getWorkspacesDir() ? known.names : readWorkspaceNames();
}

/** Stands in the folder of a workspace that was deleted, and its time says when. The folder stays where it is, so nothing that still uses it is in the way. */
const DELETED_MARK = '.deleted';
/** The time of the mark once nobody may bring the workspace back any more. */
export const RETENTION_ENDED = 0;

/**
 * FLUJO up to 3.51 does not know the mark and shows the workspace again. It writes this file in every workspace it opens
 * that has none. So the file goes with the deletion, and where it is back, people went on in the workspace.
 */
const signOfEarlierFlujo = (workspace: string) =>
  path.join(getWorkspaceDir(workspace), 'db', `${StorageKey.MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8}.json`);

/** When an earlier FLUJO opened this deleted workspace first. */
export async function openedByEarlierFlujoAt(workspace: string): Promise<number | undefined> {
  return (await fs.stat(signOfEarlierFlujo(workspace)).catch(() => undefined))?.mtimeMs;
}

export async function forgetEarlierFlujo(workspace: string): Promise<void> {
  await fs.rm(signOfEarlierFlujo(workspace), { force: true });
}

/** When this workspace was deleted. `undefined`: it was not, or it is not there at all. */
export async function workspaceDeletedAt(workspace: string): Promise<number | undefined> {
  if (!isValidWorkspaceName(workspace) || workspace === DEFAULT_WORKSPACE) return undefined;
  try {
    return (await fs.stat(path.join(getWorkspaceDir(workspace), DELETED_MARK))).mtimeMs;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
}

/** The deleted workspaces whose folders are still there, with what people called them. */
export async function listDeletedWorkspaces(): Promise<{ name: string; title?: string; deletedAt: number; deletedBy?: string }[]> {
  const found = await Promise.all((await readWorkspaceFolders()).map(async (name) => {
    const deletedAt = await workspaceDeletedAt(name);
    if (deletedAt === undefined) return [];
    const { title } = await readWorkspaceMetadata(name).catch((): WorkspaceMetadata => ({}));
    const deletedBy = await fs.readFile(path.join(getWorkspaceDir(name), DELETED_MARK), 'utf8').catch(() => '');
    return [{ name, ...(typeof title === 'string' && title ? { title } : {}), deletedAt, ...(deletedBy ? { deletedBy } : {}) }];
  }));
  return found.flat();
}

async function readWorkspaceNames(): Promise<string[]> {
  const known = knownNames.__flujo_workspace_names ??= {};
  const folders = await readWorkspaceFolders();
  const deleted = await Promise.all(folders.map(workspaceDeletedAt));
  const names = folders.filter((_name, index) => deleted[index] === undefined);
  known.last = { root: getWorkspacesDir(), names };
  return names;
}

async function readWorkspaceFolders(): Promise<string[]> {
  const root = getWorkspacesDir();
  const names = new Set<string>([DEFAULT_WORKSPACE]);

  type WorkspaceDirent = {
    name: string;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  };
  let entries: WorkspaceDirent[] = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    // No workspaces directory yet (fresh install, or migration not run): the
    // default workspace is still the correct answer.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') entries = [];
    else throw error;
  }

  const aliases = new Map<string, string[]>();
  for (const entry of entries) {
    if (!isValidWorkspaceName(entry.name)) continue;
    const folded = entry.name.toLowerCase();
    const group = aliases.get(folded) ?? [];
    group.push(entry.name);
    aliases.set(folded, group);
  }

  for (const entry of entries) {
    if (!isValidWorkspaceName(entry.name)) continue;
    if ((aliases.get(entry.name.toLowerCase())?.length ?? 0) > 1) continue;
    if (entry.isDirectory()) {
      names.add(entry.name);
      continue;
    }
    // Workspace roots must be real directories, never symlinks or junctions.
    if (entry.isSymbolicLink()) continue;
  }

  return [...names]
    .sort((a, b) => {
      if (a === DEFAULT_WORKSPACE) return -1;
      if (b === DEFAULT_WORKSPACE) return 1;
      return a.localeCompare(b);
    });
}

// Every request revalidates its workspace's folders; requests arriving
// together share one fresh check of the disk (#757).
const existenceChecks = new SharedFreshChecks<boolean>();
const folderChecks = new SharedFreshChecks<string>();

/** Whether a (syntactically valid) workspace exists on disk and was not deleted. */
export function workspaceExists(workspace: string): Promise<boolean> {
  if (!isValidWorkspaceName(workspace)) return Promise.resolve(false);
  return existenceChecks.run(getWorkspaceDir(workspace), () => checkWorkspaceExists(workspace));
}

async function checkWorkspaceExists(workspace: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(getWorkspacesDir(), { withFileTypes: true });
    const aliases = entries.filter(entry =>
      isValidWorkspaceName(entry.name)
      && entry.name.toLowerCase() === workspace.toLowerCase(),
    );
    if (aliases.length !== 1 || aliases[0].name !== workspace) return false;
    const stat = await fs.lstat(getWorkspaceDir(workspace));
    return stat.isDirectory() && !stat.isSymbolicLink() && await workspaceDeletedAt(workspace) === undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function assertRealDirectory(candidate: string, label: string): Promise<void> {
  const stat = await fs.lstat(candidate);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a file, symlink, or junction: ${candidate}`);
  }
}

/** Revalidate on every use, creating only directories that are actually missing. */
async function ensureRealDirectory(candidate: string, label: string): Promise<void> {
  try {
    await assertRealDirectory(candidate, label);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await fs.mkdir(candidate, { recursive: true });
    await assertRealDirectory(candidate, label);
  }
}

async function ensureWorkspacesRoot(): Promise<string> {
  const dataRoot = getDataDir();
  const workspacesRoot = getWorkspacesDir();
  await ensureRealDirectory(dataRoot, 'FLUJO data root');
  await ensureRealDirectory(workspacesRoot, 'Workspaces root');
  return workspacesRoot;
}

async function resolveManagedWorkspace(workspace: string): Promise<string> {
  const name = assertValidWorkspaceName(workspace);
  const root = getWorkspacesDir();
  let siblings: string[];
  try {
    siblings = await fs.readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new WorkspaceMutationError(
        'WORKSPACE_NOT_FOUND',
        `Workspace ${JSON.stringify(name)} does not exist.`,
      );
    }
    throw error;
  }

  const aliases = siblings.filter(sibling =>
    isValidWorkspaceName(sibling) && sibling.toLowerCase() === name.toLowerCase(),
  );
  if (aliases.length !== 1 || aliases[0] !== name) {
    throw new WorkspaceMutationError(
      'WORKSPACE_NOT_FOUND',
      `Workspace ${JSON.stringify(name)} does not exist or is ambiguous on disk.`,
    );
  }

  const dir = getWorkspaceDir(name);
  let stat;
  try {
    stat = await fs.lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new WorkspaceMutationError(
        'WORKSPACE_NOT_FOUND',
        `Workspace ${JSON.stringify(name)} does not exist.`,
      );
    }
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new WorkspaceMutationError(
      'WORKSPACE_NOT_FOUND',
      `Workspace ${JSON.stringify(name)} is not a managed directory.`,
    );
  }

  const [canonicalRoot, canonicalWorkspace] = await Promise.all([
    canonicalRealpath(root),
    canonicalRealpath(dir),
  ]);
  const relative = path.relative(canonicalRoot, canonicalWorkspace);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new WorkspaceMutationError(
      'WORKSPACE_NOT_FOUND',
      `Workspace ${JSON.stringify(name)} is outside the managed workspace root.`,
    );
  }
  return dir;
}

/** Create a workspace namespace with independent copies of shipped MCP packages. */
export async function createWorkspace(workspace: string): Promise<WorkspaceInfo> {
  return withWorkspaceNamespaceMutation(() => createWorkspaceWithinNamespaceLock(workspace));
}

/** The folder name closest to what a person called it: `Kunden Süd` → `Kunden-Sud`. */
function workspaceFolderName(title: string): string {
  const slug = title.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '');
  const name = slug.slice(0, WORKSPACE_FOLDER_NAME_LENGTH);
  return isValidWorkspaceName(name) ? name : 'workspace';
}
/** Work of a workspace that is gone for good can still be on its way, so a new one gets another folder until FLUJO starts again. */
const goneNames = (globalThis as typeof globalThis & { __flujo_gone_workspaces?: Set<string> }).__flujo_gone_workspaces ??= new Set();
/** Removed for good while this FLUJO runs: what still comes for it is dropped and never makes its folder again. */
export const isWorkspaceGone = (workspace: string): boolean => goneNames.has(workspace);
/** Leaves room for `-2`, `-3`, … within the 64 characters a folder name may have. */
const WORKSPACE_FOLDER_NAME_LENGTH = 56;

/** The folder for a new workspace that people call `wanted`. A deleted one of this name still has its own. */
export async function freeWorkspaceFolder(wanted: string): Promise<string> {
  const root = await ensureWorkspacesRoot();
  const taken = new Set([DEFAULT_WORKSPACE, ...await fs.readdir(root), ...goneNames].map(name => name.toLowerCase()));
  const base = isValidWorkspaceName(wanted) ? wanted : workspaceFolderName(wanted);
  const free = (candidate: string) => !taken.has(candidate.toLowerCase());
  return free(base) ? base : freeName(workspaceFolderName(base), candidate => !free(candidate));
}

/** What the file `WORKSPACE_METADATA_FILE` of a new workspace says when its folder is called `folder`. */
export const newWorkspaceMetadata = (folder: string, title: string): string =>
  JSON.stringify({ roots: [], ...(folder === title ? {} : { title }) });

/** Create a workspace a person named. Any name works, also one that another workspace has. */
export async function createNamedWorkspace(title: unknown): Promise<WorkspaceInfo> {
  const wanted = assertWorkspaceTitle(title);
  return withWorkspaceNamespaceMutation(async () => {
    const name = await freeWorkspaceFolder(wanted);
    const created = await createWorkspaceWithinNamespaceLock(name);
    return name === wanted ? created : writeWorkspaceTitle(name, wanted);
  });
}

function assertWorkspaceTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.replace(/\p{Cc}+/gu, ' ').trim() : '';
  if (!title) throw new WorkspaceMutationError('WORKSPACE_NAME_REQUIRED', 'A workspace needs a name.');
  return title;
}

async function writeWorkspaceTitle(name: string, title: string): Promise<WorkspaceInfo> {
  await updateWorkspaceMetadata(name, ({ title: _before, ...current }) => title === name ? current : { ...current, title });
  return workspaceInfo(name);
}

/** One installation-wide namespace lock also used by atomic recovery publication. */
export async function withWorkspaceNamespaceMutation<T>(task: () => Promise<T>): Promise<T> {
  const selectedWorkspace = getCurrentWorkspace();
  const { withWorkspaceRuntimeLock } = await import('@/backend/services/enduringAgents/runtimeLock');
  return runWithWorkspace(DEFAULT_WORKSPACE, () => withWorkspaceRuntimeLock(
    'workspace-namespace', () => runWithWorkspace(selectedWorkspace, task).finally(() => { delete knownNames.__flujo_workspace_names; }),
  ));
}

async function createWorkspaceWithinNamespaceLock(workspace: string): Promise<WorkspaceInfo> {
  const name = assertValidWorkspaceName(workspace);
  if (name === DEFAULT_WORKSPACE) {
    throw new WorkspaceMutationError(
      'WORKSPACE_ALREADY_EXISTS',
      `Workspace ${JSON.stringify(DEFAULT_WORKSPACE)} already exists.`,
    );
  }

  const root = await ensureWorkspacesRoot();
  const aliases = [...await fs.readdir(root), ...goneNames].filter(sibling =>
    isValidWorkspaceName(sibling) && sibling.toLowerCase() === name.toLowerCase(),
  );
  if (aliases.length > 0) {
    throw new WorkspaceMutationError(
      'WORKSPACE_ALREADY_EXISTS',
      `A workspace named ${JSON.stringify(name)} already exists.`,
    );
  }

  const dir = getWorkspaceDir(name);
  try {
    await fs.mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new WorkspaceMutationError(
        'WORKSPACE_ALREADY_EXISTS',
        `A workspace named ${JSON.stringify(name)} already exists.`,
      );
    }
    throw error;
  }

  try {
    await ensureWorkspaceDirs(name);
    // Package bytes and persisted launch records are one creation contract.
    // Provision under the new namespace without starting secret-dependent services.
    const { migrateShippedMcpServers } = await import('@/backend/services/mcp/shippedServerMigration');
    await runWithWorkspace(name, () => migrateShippedMcpServers());
  } catch (error) {
    // This call created `dir`, so a failed layout initialization can safely
    // roll it back without touching any pre-existing workspace.
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  return workspaceInfo(name);
}

/** Change what people call a workspace. Its folder stays, so everything that runs in it or links to it goes on. */
export async function renameWorkspace(workspace: string, title: unknown): Promise<WorkspaceInfo> {
  return writeWorkspaceTitle(assertValidWorkspaceName(workspace), assertWorkspaceTitle(title));
}

/** Persist folders inherited by all MCP connections in this workspace. */
export async function updateWorkspaceRoots(
  workspace: string,
  roots: unknown,
): Promise<WorkspaceInfo> {
  const name = assertValidWorkspaceName(workspace);
  const normalized = assertWorkspaceRoots(roots);
  await updateWorkspaceMetadata(name, current => ({ ...current, roots: normalized }));
  return workspaceInfo(name);
}

async function deletedMark(workspace: string): Promise<string> {
  if (assertValidWorkspaceName(workspace) === DEFAULT_WORKSPACE) {
    throw new WorkspaceMutationError('DEFAULT_WORKSPACE_PROTECTED', 'default-workspace cannot be deleted.');
  }
  return path.join(await resolveManagedWorkspace(workspace), DELETED_MARK);
}

/** From now on this workspace is not listed and answers nobody. One that is deleted already keeps its time. */
export async function markWorkspaceDeleted(workspace: string, at = Date.now(), by = ''): Promise<void> {
  await withWorkspaceNamespaceMutation(async () => {
    const mark = await deletedMark(workspace);
    if (await workspaceDeletedAt(workspace) !== undefined) return;
    await forgetEarlierFlujo(workspace);
    await writeDeletedMark(mark, at, by);
  });
}

async function writeDeletedMark(mark: string, at: number, by: string): Promise<void> {
  await fs.writeFile(mark, by);
  await fs.utimes(mark, at / 1000, at / 1000);
}

/** Nobody has to be told any more who deleted it. */
export async function forgetWhoDeleted(workspace: string): Promise<void> {
  await withWorkspaceNamespaceMutation(async () => {
    const at = await workspaceDeletedAt(workspace);
    if (at !== undefined) await writeDeletedMark(await deletedMark(workspace), at, '');
  });
}

/** Takes a workspace out of "Recently deleted", with everything as it was. */
export async function unmarkWorkspaceDeleted(workspace: string): Promise<void> {
  await withWorkspaceNamespaceMutation(async () => fs.rm(await deletedMark(workspace), { force: true }));
}

/** Its time under "Recently deleted" is over, also when its folder cannot be removed yet. */
export async function endWorkspaceRetention(workspace: string): Promise<void> {
  await fs.utimes(await deletedMark(workspace), RETENTION_ENDED, RETENTION_ENDED);
}

/** A just-stopped MCP server or the indexer can still hold a file in the tree: about 1.5 s in total. */
const WORKSPACE_DELETE_RETRY_DELAYS_MS: readonly number[] = Object.freeze([100, 200, 400, 800]);

/** Removes a deleted workspace with all of its data. Nobody else wants its folder: it is deleted, and its name is not used again. */
export async function removeWorkspace(workspace: string): Promise<void> {
  const mark = await deletedMark(workspace);
  const dir = path.dirname(mark);
  if (await workspaceDeletedAt(workspace) === undefined) throw new Error(`Workspace ${JSON.stringify(workspace)} is not deleted.`);
  goneNames.add(workspace);
  const removeAll = (target: string) => retryTransientFileOperation(() => fs.rm(target, { recursive: true, force: true }), {
    label: 'workspace-delete', delaysMs: WORKSPACE_DELETE_RETRY_DELAYS_MS,
  });
  // The mark goes last: a folder that could be removed only in part never looks like a workspace again.
  for (const entry of await fs.readdir(dir)) if (entry !== DELETED_MARK) await removeAll(path.join(dir, entry));
  await removeAll(dir);
  forgetCachedWorkspace(workspace);
}

/** Create the complete workspace-owned directory set if missing. Idempotent. */
export function ensureWorkspaceDirs(workspace?: string): Promise<string> {
  const dir = getWorkspaceDir(workspace);
  return folderChecks.run(dir, () => checkWorkspaceDirs(dir));
}

async function checkWorkspaceDirs(dir: string): Promise<string> {
  const workspacesRoot = await ensureWorkspacesRoot();

  const expectedName = path.basename(dir);
  const siblings = await fs.readdir(workspacesRoot);
  const aliases = siblings.filter(name =>
    isValidWorkspaceName(name) && name.toLowerCase() === expectedName.toLowerCase(),
  );
  if (aliases.some(name => name !== expectedName) || aliases.length > 1) {
    throw new Error(
      `Workspace name ${JSON.stringify(expectedName)} conflicts with a case alias on disk: ` +
      aliases.join(', '),
    );
  }

  await ensureRealDirectory(dir, `Workspace ${expectedName}`);
  const canonicalRoot = await canonicalRealpath(workspacesRoot);
  const canonicalWorkspace = await canonicalRealpath(dir);
  const rel = path.relative(canonicalRoot, canonicalWorkspace);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Workspace directory escapes the workspaces root: ${dir}`);
  }
  for (const sub of WORKSPACE_SUBTREES) {
    const subtree = path.join(dir, sub);
    await ensureRealDirectory(subtree, `Workspace subtree ${sub}`);
  }
  return dir;
}
