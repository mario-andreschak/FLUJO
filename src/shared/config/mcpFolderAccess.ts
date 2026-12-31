/**
 * Which folders the tool servers may use (#1492):
 *
 * - `off`: the whole computer.
 * - `auto` (default): a chat that belongs to a project is limited to the
 *   workspace's project folders; a chat without a project uses the whole
 *   computer.
 * - `always`: every chat is limited to the configured folders.
 *
 * Operator ceilings (`FLUJO_FS_ROOTS`, `FLUJO_BASH_ROOTS`) apply in every mode.
 */
export const MCP_FOLDER_ACCESS = ['off', 'auto', 'always'] as const;
export type McpFolderAccess = typeof MCP_FOLDER_ACCESS[number];
export const DEFAULT_MCP_FOLDER_ACCESS: McpFolderAccess = 'auto';

/** Declared by a server that honours the folders FLUJO sends with each call (`mcp-servers/shared`). */
export const MCP_CALL_FOLDERS_CAPABILITY = 'io.flujo/call-folders';
/** Declared by the file server when it also keeps a call for somebody who may start no program to their own files. */
export const MCP_OWN_FILES_CAPABILITY = 'io.flujo/own-files';

/** The on/off switch this choice replaced; read only to carry a saved choice over. */
const LEGACY_SWITCH = 'restrictMcpFilesystemToRoots';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isMcpFolderAccess(value: unknown): value is McpFolderAccess {
  return typeof value === 'string' && (MCP_FOLDER_ACCESS as readonly string[]).includes(value);
}

/**
 * The saved choice. A setting saved by the old switch carries over: on →
 * `always`, switched back off → `off`. Never set → `auto`.
 */
export function mcpFolderAccessOf(settings: unknown): McpFolderAccess {
  if (!isRecord(settings)) return DEFAULT_MCP_FOLDER_ACCESS;
  const saved = isRecord(settings.mcp) ? settings.mcp.folderAccess : undefined;
  if (isMcpFolderAccess(saved)) return saved;
  const legacy = isRecord(settings.experimental) ? settings.experimental[LEGACY_SWITCH] : undefined;
  if (legacy === true) return 'always';
  if (legacy === false) return 'off';
  return DEFAULT_MCP_FOLDER_ACCESS;
}

/** Settings with the old switch moved to `mcp.folderAccess`; anything else passes through. */
export function withMigratedFolderAccess<T>(settings: T): T {
  if (!isRecord(settings) || !isRecord(settings.experimental) || !(LEGACY_SWITCH in settings.experimental)) {
    return settings;
  }
  const experimental = { ...settings.experimental };
  const legacy = experimental[LEGACY_SWITCH];
  delete experimental[LEGACY_SWITCH];
  const mcp = isRecord(settings.mcp) ? { ...settings.mcp } : {};
  if (!isMcpFolderAccess(mcp.folderAccess) && typeof legacy === 'boolean') {
    mcp.folderAccess = legacy ? 'always' : 'off';
  }
  return { ...settings, experimental, mcp } as T;
}
