import path from 'node:path';
import type { MCPHostPathAccessConfig, MCPServerIcon, MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';

type Environment = Readonly<Record<string, string | undefined>>;

export type ShippedMcpServerDescriptor = {
  defaultName: string;
  packageId: string;
  legacyPackageIds?: readonly string[];
  packageDirectory: string;
  /** Turned on by hand for this server, which also gives its views the runtime broker (mcpClientFeatures.ts). */
  enableMcpApps?: true;
  icons: MCPServerIcon[];
  hostPathAccess?: MCPHostPathAccessConfig;
  /**
   * What somebody can do with it on this computer: everything the account of FLUJO can (then it needs the right to start
   * programs at every use, see appUse.ts), everything too but it can be kept to some folders, or only what they may do anyway.
   */
  reaches: 'whole-computer' | 'chosen-folders' | 'own-rights';
};

/**
 * Installer records for the MCP packages distributed with FLUJO. These names are
 * only defaults used when provisioning a record; runtime behavior is driven by
 * the persisted config, so users may rename or delete every installed server.
 */
export const SHIPPED_MCP_SERVERS: readonly ShippedMcpServerDescriptor[] = [
  {
    defaultName: 'flujo',
    packageId: '@mario.andreschak/mcp-flujo',
    legacyPackageIds: ['@flujo-ai/mcp-flujo'],
    packageDirectory: 'flujo',
    icons: [{ src: '/mcp-icons/flujo.svg', mimeType: 'image/svg+xml' }],
    reaches: 'own-rights',
  },
  {
    defaultName: 'filesystem',
    packageId: '@mario.andreschak/mcp-filesystem',
    packageDirectory: 'filesystem',
    icons: [{ src: '/mcp-icons/filesystem.svg', mimeType: 'image/svg+xml' }],
    reaches: 'chosen-folders',
    hostPathAccess: {
      environmentRootVariables: ['FLUJO_FS_ROOTS'],
    },
  },
  {
    defaultName: 'bash',
    packageId: '@mario.andreschak/mcp-bash',
    legacyPackageIds: ['@flujo-ai/mcp-bash'],
    packageDirectory: 'bash',
    icons: [{ src: '/mcp-icons/bash.svg', mimeType: 'image/svg+xml' }],
    reaches: 'whole-computer',
    enableMcpApps: true,
    hostPathAccess: {
      environmentRootVariables: ['FLUJO_BASH_ROOTS', 'FLUJO_FS_ROOTS'],
    },
  },
  {
    defaultName: 'browser',
    packageId: '@mario.andreschak/mcp-browser',
    legacyPackageIds: ['@flujo-ai/mcp-browser'],
    packageDirectory: 'browser',
    icons: [{ src: '/mcp-icons/browser.svg', mimeType: 'image/svg+xml' }],
    reaches: 'whole-computer',
    enableMcpApps: true,
  },
] as const;

export function shippedMcpAppRoot(env: Environment = process.env): string {
  return path.resolve(env.FLUJO_APP_ROOT?.trim() || process.cwd());
}

/**
 * Locate the installation-wide Patchright browser cache before stdio runtime
 * isolation replaces HOME, USERPROFILE, LOCALAPPDATA and XDG_CACHE_HOME.
 *
 * Patchright's install script writes browser binaries to Playwright's standard
 * per-user cache unless PLAYWRIGHT_BROWSERS_PATH is explicit. The binaries are
 * immutable installation assets rather than workspace data, so bundled browser
 * children may share them while profiles, downloads and generated media remain
 * below the selected workspace.
 */
export function resolvePlaywrightBrowsersPath(
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const explicit = env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  if (explicit) return explicit;
  const pathApi = platform === 'win32' ? path.win32 : path.posix;

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return pathApi.join(localAppData, 'ms-playwright');
    const userProfile = env.USERPROFILE?.trim();
    return userProfile
      ? pathApi.join(userProfile, 'AppData', 'Local', 'ms-playwright')
      : undefined;
  }

  const home = env.HOME?.trim();
  if (platform === 'darwin') {
    return home ? pathApi.join(home, 'Library', 'Caches', 'ms-playwright') : undefined;
  }
  const cacheHome = env.XDG_CACHE_HOME?.trim();
  if (cacheHome) return pathApi.join(cacheHome, 'ms-playwright');
  return home ? pathApi.join(home, '.cache', 'ms-playwright') : undefined;
}

/**
 * Forward only the operator controls needed by the standalone child process.
 * The result is stored on the server's record, so FLUJO's own address is not
 * part of it: `bundledServerAddress` fills that in at every launch.
 */
export function shippedServerEnv(
  descriptor: ShippedMcpServerDescriptor,
  env: Environment = process.env,
): Record<string, string> {
  const workspace = getCurrentWorkspace();
  const parentDataDir = path.resolve(
    env.FLUJO_PARENT_DATA_DIR?.trim()
      || env.FLUJO_DATA_DIR?.trim()
      || process.cwd(),
  );
  const workspaceDataDir = path.join(parentDataDir, 'workspaces', workspace);
  const result: Record<string, string> = {
    FLUJO_PARENT_DATA_DIR: parentDataDir,
    FLUJO_DATA_DIR: workspaceDataDir,
    FLUJO_WORKSPACE: workspace,
  };
  const forwarded = new Set([
    'FLUJO_EXTRA_CA_CERTS',
    'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'SSL_CERT_FILE',
  ]);

  if (descriptor.defaultName === 'flujo') {
    forwarded.add('FLUJO_SYSTEM_SCREENSHOT_ENABLED');
  } else if (descriptor.defaultName === 'filesystem') {
    forwarded.add('FLUJO_FS_ROOTS');
  } else if (descriptor.defaultName === 'bash') {
    forwarded.add('FLUJO_BASH_ROOTS');
    forwarded.add('FLUJO_FS_ROOTS');
  } else if (descriptor.defaultName === 'browser') {
    // A new browser server starts with the host's security limits and the
    // places its programs live. Everything else is the server's own setting.
    for (const key of [
      'FLUJO_BROWSER_ALLOWED_ORIGINS',
      'FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS',
      'FLUJO_BROWSER_RESTRICT_NAVIGATION',
      'FLUJO_BROWSER_ALLOW_SERVICE_WORKERS',
      'FLUJO_BROWSER_ALLOW_LOCAL_CAPTURE',
      'FLUJO_BROWSER_LOCAL_CAPTURE_ROOTS',
      'FLUJO_BROWSER_EXECUTABLE_PATH',
      'FLUJO_BROWSER_CHANNEL',
      'FLUJO_FFMPEG_PATH',
      'PLAYWRIGHT_BROWSERS_PATH',
      'FLUJO_BROWSER_STREAM_ENABLED',
      'FLUJO_BROWSER_STREAM_HOST',
      'FLUJO_BROWSER_STREAM_PORT',
      'FLUJO_BROWSER_STREAM_PUBLIC_ORIGIN',
      'FLUJO_MCP_APP_SANDBOX_ALLOW_ALL',
    ]) forwarded.add(key);
  }

  for (const key of forwarded) {
    const value = env[key];
    if (typeof value === 'string') result[key] = value;
  }
  if (
    descriptor.defaultName === 'browser'
    && !result.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS?.trim()
  ) {
    result.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS = '1';
  }
  if (descriptor.defaultName === 'browser') {
    const browsersPath = resolvePlaywrightBrowsersPath(env);
    if (browsersPath) result.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
  }
  // Explicit forwarded values must never overwrite the workspace process
  // boundary established above.
  result.FLUJO_PARENT_DATA_DIR = parentDataDir;
  result.FLUJO_DATA_DIR = workspaceDataDir;
  result.FLUJO_WORKSPACE = workspace;
  if (descriptor.defaultName === 'browser') {
    // These are durable outputs. Operator values are useful when the browser
    // package is run standalone, but the FLUJO-managed copy must always keep
    // them in the selected workspace.
    result.FLUJO_BROWSER_PROFILE_DIR = path.join(workspaceDataDir, 'browser-profile', 'trusted');
    result.FLUJO_BROWSER_SCREENSHOT_DIR = path.join(workspaceDataDir, 'screenshots', 'browser');
    result.FLUJO_BROWSER_RECORD_DIR = path.join(workspaceDataDir, 'recordings', 'browser');
  }
  return result;
}

/** Where FLUJO and its programs are on one computer; every launch fills in its own. */
export const runtimeEnvironmentKeys: ReadonlySet<string> = new Set([
  'FLUJO_PARENT_DATA_DIR', 'FLUJO_DATA_DIR', 'FLUJO_WORKSPACE',
  'FLUJO_BASE_URL',
  'FLUJO_BROWSER_PROFILE_DIR', 'FLUJO_BROWSER_SCREENSHOT_DIR', 'FLUJO_BROWSER_RECORD_DIR',
  'PLAYWRIGHT_BROWSERS_PATH',
]);

/** Identify a bundled package by immutable install/source identity, not display name. */
export function shippedDescriptorForConfig(config: MCPStdioConfig): ShippedMcpServerDescriptor | undefined {
  const record = config as MCPStdioConfig & { internalPackage?: unknown };
  const sourceId = record.source?.type === 'marketplace' ? record.source.id : undefined;
  return SHIPPED_MCP_SERVERS.find(descriptor => {
    const ids = [descriptor.packageId, ...(descriptor.legacyPackageIds ?? [])];
    return ids.includes(sourceId ?? '') || ids.includes(
      typeof record.internalPackage === 'string' ? record.internalPackage : '',
    );
  });
}

/** Whether this is a program of FLUJO in the form FLUJO starts it itself, so nobody else chose what runs. */
export function startsAsShipped(config: MCPStdioConfig): boolean {
  const descriptor = shippedDescriptorForConfig(config);
  if (!descriptor) return false;
  const shipped = createShippedServerConfig(descriptor);
  const home = getWorkspaceDataDir();
  const folder = path.resolve(home, config.rootPath || config.cwd || '');
  return config.command === shipped.command && JSON.stringify(config.args) === JSON.stringify(shipped.args)
    && folder === path.resolve(home, shipped.cwd!);
}

/** Build the ordinary persisted stdio record installed for one shipped package. */
export function createShippedServerConfig(
  descriptor: ShippedMcpServerDescriptor,
  env: Environment = process.env,
): MCPStdioConfig {
  // Ordinary relative stdio paths resolve against the selected workspace at
  // launch, so renaming a workspace cannot strand its package entrypoints.
  const packageRoot = path.join('mcp-servers', descriptor.packageDirectory);
  return {
    name: descriptor.defaultName,
    transport: 'stdio',
    command: 'node',
    args: ['./dist/index.js'],
    env: shippedServerEnv(descriptor, env),
    cwd: packageRoot,
    disabled: false,
    rootPath: packageRoot,
    roots: [],
    _buildCommand: '',
    _installCommand: '',
    source: { type: 'marketplace', id: descriptor.packageId },
    icons: descriptor.icons,
    exposeAsMcpServer: true,
    ...(descriptor.enableMcpApps ? { enableMcpApps: true } : {}),
    ...(descriptor.hostPathAccess
      ? { hostPathAccess: descriptor.hostPathAccess }
      : {}),
  };
}
