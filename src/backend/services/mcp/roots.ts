import { registerTaskInputHandler } from './taskInputHandlers';
import { isInside } from './internal/confinement';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ListRootsRequestSchema, Root } from '@modelcontextprotocol/sdk/types.js';
import { createLogger } from '@/utils/logger';
import { folderForApp } from './valueForServer';
import { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { isMcpTransport } from './transportAdmission';
import { assertHostMcpLaunchAllowed } from './isolation';
import { serverConfigInUse } from './retiringServers';
import { isSameApp } from './connectionNames';
import { getManagedTrustedHost } from './trustedHost';
import {
  bindToCurrentWorkspace,
  DEFAULT_WORKSPACE,
  getCurrentWorkspace,
  getWorkspaceDataDir,
  workspaceCacheKey,
} from '@/utils/workspace';
import {
  isProjectAwareServer,
  loadWorkspaceProjectRoots,
  folderOfWork,
  readEffectiveChatBinding,
} from '@/backend/services/projects/projectStore';
import { MCP_CALL_FOLDERS_CAPABILITY, MCP_OWN_FILES_CAPABILITY, mcpFolderAccessOf, type McpFolderAccess } from '@/shared/config/mcpFolderAccess';

const log = createLogger('backend/services/mcp/roots');

/**
 * Filesystem roots exposed when folder access is not limited. Windows needs
 * one entry per mounted drive; POSIX has one root.
 */
export async function unrestrictedHostRoots(): Promise<Root[]> {
  if (process.platform !== 'win32') {
    return [{ uri: pathToFileURL('/').href, name: '/' }];
  }

  // Probe every drive at once: a disconnected network drive can take seconds
  // to answer, and an inaccessible one must not break roots/list.
  const drives = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`);
  const mounted = await Promise.all(drives.map(drive => fs.access(drive).then(() => true, () => false)));
  const roots: Root[] = drives
    .filter((_, index) => mounted[index])
    .map(drive => ({ uri: pathToFileURL(drive).href, name: drive }));
  if (roots.length > 0) return roots;

  const fallback = path.parse(process.cwd()).root || 'C:\\';
  return [{ uri: pathToFileURL(fallback).href, name: fallback }];
}

/** Which folders apps may use, as chosen in Settings. While that cannot be read, only the configured ones. */
export async function loadMcpFolderAccess(): Promise<McpFolderAccess> {
  try {
    const { loadItem } = await import('@/utils/storage/backend');
    const settings = await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
    return mcpFolderAccessOf(settings);
  } catch (error) {
    log.warn('Could not read which folders apps may use. Until it can be read again, they use only the configured folders.', error);
    return 'always';
  }
}

type CapabilityOwner = { getServerCapabilities?: () => unknown };

function declares(config: MCPServerConfig, owner: CapabilityOwner | undefined, capability: string): boolean {
  if (!isProjectAwareServer(config)) return false;
  const capabilities = owner?.getServerCapabilities?.() as { experimental?: Record<string, unknown> } | undefined;
  return Boolean(capabilities?.experimental?.[capability]);
}

/**
 * Whether this connection's server honours the folders FLUJO sends with each
 * call. Only FLUJO's own bash and filesystem servers do, and only a copy that
 * says so: an older or hand-edited workspace copy ignores them.
 */
export function serverLimitsEachCall(config: MCPServerConfig, owner?: CapabilityOwner): boolean {
  return declares(config, owner, MCP_CALL_FOLDERS_CAPABILITY);
}

/** The same for a call that may touch only the own files of somebody who may start no program (`ownFilesOnly`). */
export function serverKeepsToOwnFiles(config: MCPServerConfig, owner?: CapabilityOwner): boolean {
  return declares(config, owner, MCP_OWN_FILES_CAPABILITY);
}

/**
 * Whether `roots/list` answers with the configured roots (else the whole
 * computer). One connection serves every chat, so "auto" cannot be decided
 * here per chat: a server that limits each call gets the whole computer and
 * FLUJO sends a project chat's folders with each call (`foldersForToolCall`);
 * every other server is limited whenever the workspace has projects.
 */
export function rootsListIsRestricted(
  access: McpFolderAccess,
  limitsEachCall: boolean,
  workspaceRoots: readonly string[],
): boolean {
  if (access === 'off') return false;
  if (access === 'always') return true;
  return workspaceRoots.length > 0 && !limitsEachCall;
}

// Windows lists drive letters as "the whole computer", but a project on a
// network share or in WSL (\\server\share, \\wsl.localhost\Ubuntu) lies on
// none of them. The share of every chat folder FLUJO has sent is remembered
// per workspace, so "Off" and "Auto" never leave such a chat outside its roots.
declare global {
  var __mcp_chat_share_roots: Map<string, Set<string>> | undefined;
}

/**
 * The share a Windows folder outside every drive letter lies on, such as
 * `\\server\share\` or `\\wsl.localhost\Ubuntu\`, however the path is written.
 * `localhost` is left out: a file URL cannot carry that host.
 */
export function shareRootOf(folder: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return undefined;
  const unc = folder.replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '\\\\');
  if (!/^[\\/]{2}[^\\/?.]/.test(unc)) return undefined;
  const match = /^\\\\([^\\]+)\\([^\\]+)\\?$/.exec(path.win32.parse(path.win32.normalize(unc)).root);
  if (!match || match[1].toLowerCase() === 'localhost') return undefined;
  return `\\\\${match[1]}\\${match[2]}\\`;
}

function chatShareRoots(): Set<string> {
  global.__mcp_chat_share_roots ??= new Map();
  const workspace = getCurrentWorkspace();
  let roots = global.__mcp_chat_share_roots.get(workspace);
  if (!roots) global.__mcp_chat_share_roots.set(workspace, roots = new Set());
  return roots;
}

/** A share as a root, or nothing for a share no file URL can name, such as WebDAV's `\\host@SSL\DavWWWRoot\`. */
function shareRoot(share: string): Root | undefined {
  try { return { uri: pathToFileURL(share).href, name: share }; } catch { return undefined; }
}

/** Remember the share of a chat folder FLUJO sends with a call, for this workspace. */
export function rememberChatShare(folder: string): void {
  const share = shareRootOf(folder);
  if (share && shareRoot(share)) chatShareRoots().add(share);
}

function pathOfRoot(root: Root): string | undefined {
  try { return fileURLToPath(root.uri); } catch { return undefined; }
}

/**
 * The `roots/list` answer. An unrestricted answer also lists the shares of
 * the configured and chat folders outside every drive, so "Off" is never
 * narrower than "Auto". Under "auto" a server that limits each call also gets
 * the project folders themselves, so a project chat's call is narrowed within
 * roots that contain its folder.
 */
export async function rootsListFor(
  access: McpFolderAccess,
  config: MCPServerConfig,
  workspaceRoots: string[],
  limitsEachCall: boolean,
): Promise<Root[]> {
  const configured = await resolveServerRoots(config, workspaceRoots);
  if (rootsListIsRestricted(access, limitsEachCall, workspaceRoots)) return configured;
  const host = await unrestrictedHostRoots();
  const shares = [...configured.map(root => shareRootOf(pathOfRoot(root) ?? '')), ...chatShareRoots()]
    .flatMap(share => (share && shareRoot(share)) || []);
  const projects = access === 'auto' && limitsEachCall ? configured : [];
  // Windows paths ignore case, so one share is listed once however it was typed.
  const seen = new Set<string>();
  return [...host, ...shares, ...projects].filter(root => {
    const key = process.platform === 'win32' ? root.uri.toLowerCase() : root.uri;
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/** What FLUJO sends with one call to a shipped bash/filesystem server (`_meta.flujo`). */
export interface ToolCallFolders {
  /** The chat's project folder: the default and relative-path base. */
  cwd?: string;
  /** Under "auto", the folders a project chat's call is limited to. */
  roots?: string[];
  /** For somebody who may start no program here: nothing is changed that would start one, such as the settings of Git. */
  ownFilesOnly?: true;
}

/** Under "auto", when a call's chat folder cannot be looked up: the projects, else the data folder. */
async function foldersWhenChatUnknown(): Promise<string[]> {
  try {
    const roots = await loadWorkspaceProjectRoots();
    if (roots.length > 0) return roots;
  } catch (error) {
    log.warn('Could not read the workspace projects; limiting the call to the data folder', error);
  }
  return [getWorkspaceDataDir()];
}

/**
 * The folders for one tool call. Only the shipped bash and filesystem servers
 * get any. Under "auto" a chat with a project is limited to the same roots
 * "always" would give plus the chat's own checkout, and a call whose chat folder cannot be looked up is
 * limited rather than let through; the server only lets these narrow its own
 * roots, never widen them.
 */
export async function foldersForToolCall(
  config: MCPServerConfig | null,
  conversationId: string,
): Promise<ToolCallFolders> {
  if (!isProjectAwareServer(config)) return {};
  const access = await loadMcpFolderAccess();
  let cwd: string | undefined;
  try {
    cwd = await folderOfWork(conversationId);
  } catch (error) {
    if (access !== 'auto') return {};
    log.warn(`Could not look up the chat folder for a ${config.name} call; limiting it to the projects`, error);
    return { roots: await foldersWhenChatUnknown() };
  }
  if (cwd) rememberChatShare(cwd);
  if (access !== 'auto') return { cwd };
  if (!cwd) {
    const { stored } = await readEffectiveChatBinding(conversationId).catch(() => ({ stored: 'unreadable' as const }));
    return stored === 'unreadable' ? { roots: await foldersWhenChatUnknown() } : {};
  }
  try {
    // The chat's folder is a checkout of one of the projects (checked when
    // it was bound), even when it is a worktree outside `<repo>.worktrees`.
    const roots = (await resolveServerRoots(config)).map(root => fileURLToPath(root.uri));
    return { cwd, roots: roots.some(root => isInside(root, cwd)) ? roots : [...roots, cwd] };
  } catch (error) {
    log.warn(`Could not resolve the folders for a ${config.name} call; limiting it to the chat folder`, error);
    return { cwd, roots: [cwd] };
  }
}

// ---------------------------------------------------------------------------
// MCP roots (issues 15 + 46 + owner directive of 2026-07-06)
//
// The roots client capability is ALWAYS declared (`roots: { listChanged: true }`,
// see connection.ts) — the MCP spec treats roots as a client capability whose
// declaration is independent of how many roots currently exist, and an empty
// `roots/list` result is valid. Because the capability never changes, roots can
// NEVER force a client/connection rebuild: content is resolved fresh on every
// `roots/list` request, and changes are announced via
// `notifications/roots/list_changed` (mcpService.notifyRootsChanged).
//
// The effective roots of a server are, in order:
//   1. the server-level roots from its config (`config.roots`)
//   2. ∪ all node-level roots FlowBuilder MCP nodes currently contribute (issue 46)
//   3. fallback — when 1 ∪ 2 is empty: the server's own absolute path
//      (`config.rootPath`), "as per mcp configuration". A blank/invalid rootPath
//      yields an empty list, which is spec-valid.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Node-level roots overlay (FlowBuilder MCP nodes, issue 46)
//
// MCP connections are singletons keyed by server NAME, so an MCP node in
// FlowBuilder cannot get its own scoped connection. Instead a node's roots are
// an ADDITIVE overlay: executing the node registers its roots here, and
// roots/list answers with the union of the server-level roots and all
// currently-registered node roots for that server.
//
// Registrations are keyed by node id (last write wins) and survive until the
// node next runs with different — or no — roots. Like server-level roots this
// is advisory scoping, not a sandbox. Global-backed for the same cross-module-
// instance/hot-reload reason as __mcp_clients in ./index.ts.
// ---------------------------------------------------------------------------
declare global {
  var __mcp_node_roots: Map<string, { workspace?: string; serverName: string; roots: string[] }> | undefined;
}
if (typeof global.__mcp_node_roots === 'undefined') {
  global.__mcp_node_roots = new Map();
}

function nodeRootsRegistry(): Map<string, { workspace?: string; serverName: string; roots: string[] }> {
  return global.__mcp_node_roots!;
}

function nodeKey(nodeId: string): string {
  return getCurrentWorkspace() === DEFAULT_WORKSPACE ? nodeId : workspaceCacheKey(nodeId);
}

/**
 * Register (or clear, when `roots` is empty/blank) the workspace folders a FlowBuilder
 * MCP node contributes to its bound server. Keyed by node id, so re-running a node
 * replaces its previous registration — including moving it when the node was re-bound
 * to a different server.
 *
 * Returns the names of servers whose EFFECTIVE node-roots set actually changed (the
 * new server, and the previous one on a re-bind), so the caller can send
 * `notifications/roots/list_changed` to exactly those connections. No change → empty.
 */
export function setNodeRoots(serverName: string, nodeId: string, roots: string[] | undefined): string[] {
  const cleaned = (roots ?? []).filter((r) => typeof r === 'string' && r.trim().length > 0);
  const key = nodeKey(nodeId);
  const previous = nodeRootsRegistry().get(key);

  const affected = new Set<string>([serverName]);
  if (previous) affected.add(previous.serverName);
  const before = new Map<string, string[]>();
  for (const name of affected) before.set(name, getNodeRoots(name));

  if (cleaned.length === 0) {
    if (nodeRootsRegistry().delete(key)) {
      log.debug(`Cleared node roots for node ${nodeId}`);
    }
  } else {
    nodeRootsRegistry().set(key, { workspace: getCurrentWorkspace(), serverName, roots: cleaned });
    log.debug(`Registered ${cleaned.length} node root(s) for node ${nodeId} on server ${serverName}`);
  }

  const changed: string[] = [];
  for (const name of affected) {
    const after = getNodeRoots(name);
    const prior = before.get(name) ?? [];
    if (after.length !== prior.length || after.some((r, i) => r !== prior[i])) {
      changed.push(name);
    }
  }
  return changed;
}

/** All node-contributed roots currently registered for a server (raw strings, de-duped). */
export function getNodeRoots(serverName: string): string[] {
  const out: string[] = [];
  const workspace = getCurrentWorkspace();
  for (const entry of nodeRootsRegistry().values()) {
    const entryWorkspace = entry.workspace ?? DEFAULT_WORKSPACE;
    if (entryWorkspace !== workspace || !isSameApp(entry.serverName, serverName)) continue;
    for (const root of entry.roots) {
      if (!out.includes(root)) out.push(root);
    }
  }
  return out;
}

/**
 * Returns the roots registered by a specific node for the given server, or an
 * empty array if that node has none. Used by confinement.ts for per-call
 * per-node root enforcement (issue #266).
 */
export function getNodeRootsForId(serverName: string, nodeId: string): string[] {
  const entry = nodeRootsRegistry().get(nodeKey(nodeId));
  const entryWorkspace = entry?.workspace ?? DEFAULT_WORKSPACE;
  if (!entry || entryWorkspace !== getCurrentWorkspace() || !isSameApp(entry.serverName, serverName)) return [];
  return entry.roots;
}

/** Test hook: wipe all node-level roots registrations and remembered chat shares. */
export function _resetNodeRootsForTests(): void {
  const workspace = getCurrentWorkspace();
  global.__mcp_chat_share_roots?.delete(workspace);
  for (const [key, entry] of nodeRootsRegistry()) {
    if ((entry.workspace ?? DEFAULT_WORKSPACE) === workspace) nodeRootsRegistry().delete(key);
  }
}

/**
 * Normalize a configured root (a filesystem path or a `file://` URI) into a `file://` URI,
 * as the MCP spec requires for roots. Returns null for blank/invalid input.
 */
export function normalizeRootUri(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (s.startsWith('file://')) return s;
  // Reject other URI schemes — roots are filesystem locations.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
    log.warn(`Ignoring non-file root URI: ${s}`);
    return null;
  }
  try {
    // MCP config paths use the selected workspace as their relative-path base,
    // matching process launch, config loading and confined shipped tools. Letting
    // pathToFileURL resolve them implicitly would instead use process.cwd() (the
    // FLUJO application directory in packaged/workspace installs).
    const absolute = path.isAbsolute(s) ? s : path.resolve(getWorkspaceDataDir(), s);
    return pathToFileURL(absolute).href;
  } catch (error) {
    log.warn(`Could not convert root "${s}" to a file URI:`, error);
    return null;
  }
}

/** A friendly name for a root: its last path segment. */
function rootName(uri: string): string | undefined {
  try {
    const pathname = new URL(uri).pathname.replace(/\/+$/, '');
    const segment = pathname.split('/').pop();
    return segment ? decodeURIComponent(segment) : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve one raw root entry (path / file:// URI / ${global:VAR}) into a Root, or null. */
async function resolveRootEntry(entry: string, serverName: string): Promise<Root | null> {
  const resolved = await folderForApp(entry, serverName);
  const uri = normalizeRootUri(resolved);
  return uri ? { uri, name: rootName(uri) } : null;
}

/**
 * Resolve a server's roots into MCP `Root` objects: global-variable references are
 * substituted, paths are converted to `file://` URIs, and invalid/blank entries dropped.
 *
 * The result is the UNION of the server-level roots and any node-level roots currently
 * registered for this server (FlowBuilder MCP nodes, issue 46), de-duplicated by URI.
 * When that union is empty, the server's own path (`config.rootPath`) is the default
 * root — every connection declares the roots capability, so a rootless config would
 * otherwise answer with an empty list even though the server does have a defined
 * working folder. Reading everything live — not from a frozen snapshot — is what lets
 * roots changes take effect without a reconnect.
 */
export async function resolveServerRoots(
  config: MCPServerConfig,
  inheritedWorkspaceRoots?: string[],
): Promise<Root[]> {
  const workspaceRoots = inheritedWorkspaceRoots ?? await loadWorkspaceProjectRoots();
  const raw = (config as { roots?: unknown }).roots;
  const serverRoots = Array.isArray(raw) ? raw : [];
  const entries = [...workspaceRoots, ...serverRoots, ...getNodeRoots(config.name)];

  const out: Root[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const root = await resolveRootEntry(entry, config.name);
    if (root && !seen.has(root.uri)) {
      seen.add(root.uri);
      out.push(root);
    }
  }

  // Default root: the server's own path, when the user configured no roots anywhere.
  if (out.length === 0 && typeof config.rootPath === 'string' && config.rootPath.trim()) {
    const fallback = await resolveRootEntry(config.rootPath, config.name);
    if (fallback) return [fallback];
  }

  return out;
}

/**
 * The freshest config for a server: re-read from storage by name so a roots or rootPath
 * edit made AFTER connect is served correctly (roots changes never rebuild the client,
 * so the closed-over connect-time config can go stale). A missing or invalid current
 * config cannot authorize host roots through that stale snapshot.
 */
async function freshestConfig(connectTimeConfig: MCPServerConfig): Promise<MCPServerConfig | undefined> {
  try {
    // Dynamic import to keep module init order flat (roots.ts is imported by connection.ts).
    const { loadServerConfigs } = await import('./config');
    const configs = await loadServerConfigs(connectTimeConfig.name);
    if (Array.isArray(configs)) {
      const current = serverConfigInUse(configs, connectTimeConfig.name);
      if (current && isMcpTransport(current.transport)) return current;
    }
  } catch {
    log.warn(`Could not re-load config for ${connectTimeConfig.name}; roots/list denied`);
  }
  return undefined;
}

/**
 * The `roots/list` handler body, shared by the v1 registration below and the
 * v2 client (negotiatingClient.ts): roots are resolved fresh on each request —
 * config re-read from storage, node overlay and global-variable values read
 * live — so they always reflect the current state without ever needing a
 * reconnect.
 */
export function createRootsListHandler(config: MCPServerConfig,
  owner?: { readonly transport?: unknown; close(): Promise<void> } & CapabilityOwner,
): () => Promise<{ roots: Root[] }> {
  return bindToCurrentWorkspace(async () => {
    // Container paths are granted by the private OS policy. Do not advertise
    // installation roots or interpolate host secrets into an isolated server.
    if (config.isolation !== undefined) return { roots: [] };
    const current = await freshestConfig(config);
    if (!current || current.disabled || current.isolation !== undefined) {
      if (getManagedTrustedHost(owner?.transport)) {
        await getManagedTrustedHost(owner?.transport)!.retire();
        try { await owner?.close(); } catch { /* retain lifecycle cleanup uncertainty */ }
      }
      return { roots: [] };
    }
    if (config.trustedHost !== undefined || current.trustedHost !== undefined) {
      try {
        const managed = owner && getManagedTrustedHost(owner.transport);
        if (!managed || current.transport !== 'stdio' || managed.serverName !== config.name) throw new Error();
        await managed.assertCurrent(current);
        // Trusted host roots describe only the exact approved server request.
        // Workspace/node overlays and shared-secret interpolation are not grants.
        const entries = current.roots?.length ? current.roots : current.rootPath ? [current.rootPath] : [];
        const seen = new Set<string>();
        const roots: Root[] = [];
        for (const entry of entries) {
          const uri = normalizeRootUri(entry);
          if (uri && !seen.has(uri)) { seen.add(uri); roots.push({ uri, name: rootName(uri) }); }
        }
        return { roots };
      } catch {
        await getManagedTrustedHost(owner?.transport)?.retire();
        try { await owner?.close(); } catch { /* retain lifecycle cleanup uncertainty */ }
        return { roots: [] };
      }
    }
    if (current.transport === 'stdio') {
      try { await assertHostMcpLaunchAllowed(current); }
      catch { return { roots: [] }; }
    }
    const [access, workspaceRoots] = await Promise.all([
      loadMcpFolderAccess(),
      loadWorkspaceProjectRoots(),
    ]);
    // Workspace folders describe the project context. They become an access
    // boundary only as the "Folder access" setting says.
    const roots = await rootsListFor(access, current, workspaceRoots, serverLimitsEachCall(current, owner));
    log.debug(`roots/list for ${config.name}: ${roots.length} root(s)`);
    return { roots };
  });
}

/**
 * Register the `roots/list` request handler on a client so the server can discover the
 * workspace folders FLUJO has scoped it to. Called for EVERY client (the roots
 * capability is always declared).
 */
export function registerRootsHandler(client: Client, config: MCPServerConfig): void {
  const handler = createRootsListHandler(config, client);
  registerTaskInputHandler(client, 'roots/list', handler);
  client.setRequestHandler(ListRootsRequestSchema, handler);
}
