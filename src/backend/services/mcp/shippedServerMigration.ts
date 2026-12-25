import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import path from 'node:path';
import fs from 'node:fs/promises';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getDataDir } from '@/utils/paths';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { ensureShippedWorkspacePackages } from './shippedWorkspacePackages';
import {
  createShippedServerConfig,
  SHIPPED_MCP_SERVERS,
  type ShippedMcpServerDescriptor,
  shippedMcpAppRoot,
} from './shippedServers';
import { bundledServerAddress } from './bundledServerAddress';
import { ownMcpStringValue } from '@/utils/mcp/connectionData';
import { missingStart } from '@/utils/mcp/values';
import { moveRetiredRuntimeHomeDefault } from './runtimeHomeIsolation';
import { withServerConfigTurn } from './serverConfigTurn';
import { canonicalRealpath } from '@/utils/realpath';

const log = createLogger('backend/services/mcp/shippedServerMigration');

// Keyed by workspace (#406): shipped-server provisioning writes workspace-owned
// storage markers, so workspace B must not be short-circuited by — or wait on —
// a run that is provisioning workspace A.
const migrationsInFlight = new Map<string, Promise<void>>();

type LegacyServerOverride = {
  disabled?: boolean;
  roots?: string[];
  exposeAsMcpServer?: boolean;
  enableMcpApps?: boolean;
};
type LegacyServerOverrides = Record<string, LegacyServerOverride>;
type StoredServer = Record<string, unknown>;
type StoredServers = Record<string, StoredServer>;

function applyLegacyOverride(
  stored: StoredServer,
  override?: LegacyServerOverride,
): StoredServer {
  const next = { ...stored };
  for (const key of ['disabled', 'exposeAsMcpServer', 'enableMcpApps'] as const) {
    if (typeof override?.[key] === 'boolean') next[key] = override[key];
  }
  if (Array.isArray(override?.roots)) next.roots = [...override.roots];
  return next;
}

function persistedConfig(
  config: MCPStdioConfig,
  override?: LegacyServerOverride,
): StoredServer {
  return applyLegacyOverride(
    Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'name')),
    override,
  );
}

function marketplacePackageId(stored: StoredServer): string | undefined {
  const source = stored.source;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const record = source as Record<string, unknown>;
  return record.type === 'marketplace' && typeof record.id === 'string'
    ? record.id
    : undefined;
}

function descriptorPackageIds(descriptor: ShippedMcpServerDescriptor): readonly string[] {
  return [descriptor.packageId, ...(descriptor.legacyPackageIds ?? [])];
}

function isInstalledPackage(stored: StoredServer, descriptor: ShippedMcpServerDescriptor): boolean {
  const sourceId = marketplacePackageId(stored);
  return descriptorPackageIds(descriptor).some((packageId) =>
    sourceId === packageId || stored.internalPackage === packageId
  );
}

function hasInstalledPackage(
  servers: StoredServers,
  descriptor: ShippedMcpServerDescriptor,
): boolean {
  return Object.values(servers).some((stored) =>
    isLegacyShippedRecord(stored, descriptor)
  );
}

/**
 * Seed records only when the default name is free and that package is not already
 * present under a renamed key. A user-owned same-name record always wins.
 */
async function runLegacySeedMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_INTERNAL_SERVERS_MIGRATION_V1, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const overrides = await loadItem<LegacyServerOverrides>(StorageKey.MCP_INTERNAL_OVERRIDES, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };

  for (const descriptor of SHIPPED_MCP_SERVERS) {
    if (Object.prototype.hasOwnProperty.call(nextServers, descriptor.defaultName)) {
      const stored = nextServers[descriptor.defaultName];
      // A retry after a marker-write failure sees the record written by the first
      // attempt. Reapply its restored override, while never touching a user-owned
      // collision that merely shares the default name.
      if (isLegacyShippedRecord(stored, descriptor)) {
        nextServers[descriptor.defaultName] = applyLegacyOverride(
          stored,
          overrides?.[descriptor.defaultName],
        );
      }
      continue;
    }
    if (hasInstalledPackage(nextServers, descriptor)) continue;
    nextServers[descriptor.defaultName] = persistedConfig(
      createShippedServerConfig(descriptor),
      overrides?.[descriptor.defaultName],
    );
  }

  let overridesCleared = false;
  try {
    await saveItem(StorageKey.MCP_SERVERS, nextServers);
    await saveItem(StorageKey.MCP_INTERNAL_OVERRIDES, {});
    overridesCleared = true;
    await saveItem(StorageKey.MCP_INTERNAL_SERVERS_MIGRATION_V1, true);
  } catch (error) {
    if (overridesCleared) {
      try {
        await saveItem(StorageKey.MCP_INTERNAL_OVERRIDES, overrides);
      } catch (restoreError) {
        log.error('Failed to restore MCP overrides after migration failure', restoreError);
      }
    }
    throw error;
  }
}

/** Seed browser for installations that completed V1 before that package shipped. */
async function runBrowserSeedMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_INTERNAL_BROWSER_MIGRATION_V3, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  const descriptor = SHIPPED_MCP_SERVERS.find((item) => item.packageDirectory === 'browser');
  if (
    descriptor
    && !Object.prototype.hasOwnProperty.call(nextServers, descriptor.defaultName)
    && !hasInstalledPackage(nextServers, descriptor)
  ) {
    nextServers[descriptor.defaultName] = persistedConfig(createShippedServerConfig(descriptor));
    await saveItem(StorageKey.MCP_SERVERS, nextServers);
  }
  await saveItem(StorageKey.MCP_INTERNAL_BROWSER_MIGRATION_V3, true);
}

function isLegacyShippedRecord(
  stored: StoredServer,
  descriptor: ShippedMcpServerDescriptor,
): boolean {
  if (isInstalledPackage(stored, descriptor)) return true;
  return stored.transport === 'stdio'
    && stored.command === 'npx'
    && Array.isArray(stored.args)
    && stored.args[0] === '--no-install'
    && stored.args[1] === `flujo-mcp-${descriptor.packageDirectory}`;
}

function normalizedInstalledRecord(
  stored: StoredServer,
  descriptor: ShippedMcpServerDescriptor,
): StoredServer {
  const expected = persistedConfig(createShippedServerConfig(descriptor));
  const ordinary = { ...stored };
  delete ordinary.internalPackage;
  delete ordinary.packageCapabilities;
  const storedEnv = ordinary.env && typeof ordinary.env === 'object' && !Array.isArray(ordinary.env)
    ? ordinary.env as Record<string, unknown>
    : {};
  const next: StoredServer = {
    ...ordinary,
    transport: expected.transport,
    command: expected.command,
    args: expected.args,
    cwd: expected.cwd,
    env: { ...(expected.env as Record<string, unknown>), ...storedEnv },
    source: expected.source,
    disabled: typeof ordinary.disabled === 'boolean' ? ordinary.disabled : expected.disabled,
    roots: Array.isArray(ordinary.roots) ? ordinary.roots : expected.roots,
    exposeAsMcpServer: typeof ordinary.exposeAsMcpServer === 'boolean'
      ? ordinary.exposeAsMcpServer
      : expected.exposeAsMcpServer,
    enableMcpApps: typeof ordinary.enableMcpApps === 'boolean'
      ? ordinary.enableMcpApps
      : expected.enableMcpApps,
    ...(expected.hostPathAccess ? { hostPathAccess: expected.hostPathAccess } : {}),
  };
  return next;
}

/**
 * Convert previously provisioned records to the same ordinary stdio shape used
 * for fresh installs. Package/source identity is used only by this migration, so
 * renamed records are upgraded without relying on their display name.
 */
async function runOrdinaryStdioMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_SHIPPED_SERVERS_MIGRATION_V4, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  let changed = false;

  for (const [recordName, stored] of Object.entries(nextServers)) {
    const descriptor = SHIPPED_MCP_SERVERS.find((candidate) =>
      isLegacyShippedRecord(stored, candidate)
    );
    if (!descriptor) continue;
    const normalized = normalizedInstalledRecord(stored, descriptor);
    if (JSON.stringify(normalized) !== JSON.stringify(stored)) {
      nextServers[recordName] = normalized;
      changed = true;
    }
  }

  if (changed) await saveItem(StorageKey.MCP_SERVERS, nextServers);
  await saveItem(StorageKey.MCP_SHIPPED_SERVERS_MIGRATION_V4, true);
}

/** Backfill the package directory for shipped records created with a blank server root. */
async function runShippedServerRootsMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_SHIPPED_SERVER_ROOTS_MIGRATION_V5, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  let changed = false;

  for (const [recordName, stored] of Object.entries(nextServers)) {
    const descriptor = SHIPPED_MCP_SERVERS.find((candidate) =>
      isLegacyShippedRecord(stored, candidate)
    );
    if (!descriptor || (typeof stored.rootPath === 'string' && stored.rootPath.trim())) continue;
    const expected = createShippedServerConfig(descriptor);
    nextServers[recordName] = {
      ...stored,
      args: expected.args,
      rootPath: expected.rootPath,
    };
    changed = true;
  }

  if (changed) await saveItem(StorageKey.MCP_SERVERS, nextServers);
  await saveItem(StorageKey.MCP_SHIPPED_SERVER_ROOTS_MIGRATION_V5, true);
}

/**
 * Repair browser records written under the former package id. V4/V5 could not
 * recognize those records after the package rename, so a completed migration
 * marker left their relative entrypoint and stale process error untouched.
 */
async function runBrowserRecordRepairMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_SHIPPED_BROWSER_REPAIR_MIGRATION_V6, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  const descriptor = SHIPPED_MCP_SERVERS.find((candidate) => candidate.packageDirectory === 'browser');
  let changed = false;

  if (descriptor) {
    const expected = persistedConfig(createShippedServerConfig(descriptor));
    for (const [recordName, stored] of Object.entries(nextServers)) {
      if (!isInstalledPackage(stored, descriptor)) continue;
      const repaired = normalizedInstalledRecord(stored, descriptor);
      repaired.rootPath = expected.rootPath;
      const repairedEnv = repaired.env && typeof repaired.env === 'object' && !Array.isArray(repaired.env)
        ? repaired.env as Record<string, unknown>
        : {};
      const dataDir = repairedEnv.FLUJO_DATA_DIR;
      const dataDirValue = dataDir && typeof dataDir === 'object' && !Array.isArray(dataDir) && 'value' in dataDir
        ? (dataDir as { value?: unknown }).value
        : dataDir;
      if (typeof dataDirValue === 'string' && dataDirValue.trim() && !path.isAbsolute(dataDirValue)) {
        const absoluteDataDir = path.resolve(String(expected.cwd ?? process.cwd()), dataDirValue);
        repairedEnv.FLUJO_DATA_DIR = dataDir && typeof dataDir === 'object' && !Array.isArray(dataDir)
          ? { ...dataDir, value: absoluteDataDir }
          : absoluteDataDir;
        repaired.env = repairedEnv;
      }
      for (const transient of ['error', 'path', 'status', 'stderrOutput', 'tools']) {
        delete repaired[transient];
      }
      if (JSON.stringify(repaired) !== JSON.stringify(stored)) {
        nextServers[recordName] = repaired;
        changed = true;
      }
    }
  }

  if (changed) await saveItem(StorageKey.MCP_SERVERS, nextServers);
  await saveItem(StorageKey.MCP_SHIPPED_BROWSER_REPAIR_MIGRATION_V6, true);
}

function pointsAtRelativeShippedPackageCopy(
  stored: StoredServer,
  descriptor: ShippedMcpServerDescriptor,
): boolean {
  if (typeof stored.rootPath !== 'string' || path.isAbsolute(stored.rootPath)) return false;
  const normalizedRoot = stored.rootPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return normalizedRoot === `mcp-servers/${descriptor.packageDirectory.toLowerCase()}`;
}

/**
 * Repair control-server records written under the former @flujo-ai package id.
 * Normalize legacy launch fields while retaining the workspace's package code.
 */
async function runFlujoRecordRepairMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_SHIPPED_FLUJO_REPAIR_MIGRATION_V7, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  const descriptor = SHIPPED_MCP_SERVERS.find((candidate) => candidate.packageDirectory === 'flujo');
  let changed = false;

  if (descriptor) {
    const expected = persistedConfig(createShippedServerConfig(descriptor));
    for (const [recordName, stored] of Object.entries(nextServers)) {
      if (!isInstalledPackage(stored, descriptor)) continue;
      const repaired = normalizedInstalledRecord(stored, descriptor);
      repaired.rootPath = expected.rootPath;
      for (const transient of ['error', 'path', 'status', 'stderrOutput', 'tools']) {
        delete repaired[transient];
      }
      if (JSON.stringify(repaired) !== JSON.stringify(stored)) {
        nextServers[recordName] = repaired;
        changed = true;
      }
    }
  }

  if (changed) await saveItem(StorageKey.MCP_SERVERS, nextServers);
  await saveItem(StorageKey.MCP_SHIPPED_FLUJO_REPAIR_MIGRATION_V7, true);
}

/**
 * Normalize legacy relative Bash launch fields to the selected workspace copy.
 * Keep all user controls and leave the copied package contents untouched.
 */
async function runBashRecordRepairMigration(): Promise<void> {
  const completed = await loadItem<boolean>(StorageKey.MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8, false);
  if (completed === true) return;

  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const nextServers = { ...(loaded && typeof loaded === 'object' ? loaded : {}) };
  const descriptor = SHIPPED_MCP_SERVERS.find((candidate) => candidate.packageDirectory === 'bash');
  let changed = false;

  if (descriptor) {
    const expected = persistedConfig(createShippedServerConfig(descriptor));
    for (const [recordName, stored] of Object.entries(nextServers)) {
      if (
        !isInstalledPackage(stored, descriptor)
        || !pointsAtRelativeShippedPackageCopy(stored, descriptor)
      ) continue;
      const repaired = normalizedInstalledRecord(stored, descriptor);
      repaired.rootPath = expected.rootPath;
      for (const transient of ['error', 'path', 'status', 'stderrOutput', 'tools']) {
        delete repaired[transient];
      }
      if (JSON.stringify(repaired) !== JSON.stringify(stored)) {
        nextServers[recordName] = repaired;
        changed = true;
      }
    }
  }

  if (changed) await saveItem(StorageKey.MCP_SERVERS, nextServers);
  await saveItem(StorageKey.MCP_SHIPPED_BASH_REPAIR_MIGRATION_V8, true);
}

/**
 * Move installation-owned launch records onto copies without claiming custom roots.
 * A source checkout kept its bundled packages in the data folder itself; when the
 * Windows setup replaces that checkout with the package, those paths are gone (#1777).
 */
async function pointsAtInstallationPackage(stored: StoredServer, descriptor: ShippedMcpServerDescriptor): Promise<boolean> {
  if (typeof stored.rootPath !== 'string' || !path.isAbsolute(stored.rootPath)) return false;
  const expected = path.join(shippedMcpAppRoot(), 'mcp-servers', descriptor.packageDirectory);
  const formerCheckout = path.join(getDataDir(), 'mcp-servers', descriptor.packageDirectory);
  const fold = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const storedRoot = fold(path.resolve(stored.rootPath));
  if ([expected, formerCheckout].some(candidate => storedRoot === fold(path.resolve(candidate)))) return true;
  try {
    const [actualRoot, expectedRoot] = await Promise.all([canonicalRealpath(stored.rootPath), canonicalRealpath(expected)]);
    return fold(actualRoot) === fold(expectedRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function bindWorkspacePackageCopies(): Promise<void> {
  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const next = { ...loaded };
  let changed = false;
  for (const [recordName, stored] of Object.entries(next)) {
    const descriptor = SHIPPED_MCP_SERVERS.find(candidate => isInstalledPackage(stored, candidate));
    if (!descriptor || !await pointsAtInstallationPackage(stored, descriptor)) continue;
    const expected = persistedConfig(createShippedServerConfig(descriptor));
    next[recordName] = {
      ...stored,
      command: expected.command,
      args: [...(expected.args as string[]), ...(Array.isArray(stored.args) ? stored.args.slice(1) : [])],
      cwd: expected.cwd,
      rootPath: expected.rootPath,
    };
    changed = true;
  }
  if (changed) await saveItem(StorageKey.MCP_SERVERS, next);
}

/**
 * FLUJO's own apps that came without a start command, as a backup brings them back. One that only has the name of an
 * app of FLUJO is that app, unless the app is here under another name.
 */
function builtInsWithoutStart(servers: StoredServers): [string, ShippedMcpServerDescriptor][] {
  return SHIPPED_MCP_SERVERS.flatMap(descriptor => {
    const isUnused = !hasInstalledPackage(servers, descriptor);
    return Object.entries(servers)
      .filter(([name, stored]) => missingStart({ transport: 'stdio', ...stored } as MCPServerConfig) === 'start'
        && (isInstalledPackage(stored, descriptor) || (isUnused && name === descriptor.defaultName && !stored.source)))
      .map(([name]): [string, ShippedMcpServerDescriptor] => [name, descriptor]);
  });
}

/** Starts FLUJO's own apps again that came without a start command. */
export async function repairBuiltInApps(): Promise<void> {
  const load = () => loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const servers = await load();
  const incomplete = builtInsWithoutStart(servers);
  if (incomplete.length === 0) return;
  const packages = new Set(incomplete.filter(([name]) => servers[name].disabled !== true).map(([, { packageDirectory }]) => packageDirectory));
  await ensureShippedWorkspacePackages(getWorkspaceDataDir(), undefined, [...packages]);
  await withServerConfigTurn(async () => {
    const next = { ...await load() };
    for (const [name, descriptor] of builtInsWithoutStart(next)) {
      const { command, args, cwd, rootPath, env, ...rest } = persistedConfig(createShippedServerConfig(descriptor));
      next[name] = { ...rest, ...next[name], command, args, cwd, rootPath, env: { ...(env as object), ...(next[name].env as object | undefined) } };
    }
    await saveItem(StorageKey.MCP_SERVERS, next);
  });
}

/**
 * Older versions saved the address FLUJO had when the record was made. Remove
 * one the server gets at launch anyway, so its settings never show an address
 * FLUJO has left. An approval covers the exact stored environment, so records
 * that carry one stay as they are.
 */
async function removeSavedFlujoAddress(): Promise<void> {
  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const next = { ...loaded };
  let changed = false;
  for (const [recordName, stored] of Object.entries(next)) {
    if (stored.trustedHost !== undefined || stored.isolation !== undefined
      || !SHIPPED_MCP_SERVERS.some(candidate => isInstalledPackage(stored, candidate))) continue;
    const { FLUJO_BASE_URL: raw, ...env } = (stored.env ?? {}) as Record<string, unknown>;
    const saved = ownMcpStringValue(raw);
    if (saved === undefined || bundledServerAddress(saved) !== bundledServerAddress(undefined)) continue;
    next[recordName] = { ...stored, env };
    changed = true;
  }
  if (changed) await saveItem(StorageKey.MCP_SERVERS, next);
}

/** Prepare only records that will run or be seeded, never deleted/custom/disabled servers. */
async function prepareWorkspacePackageCopies(): Promise<void> {
  const loaded = await loadItem<StoredServers>(StorageKey.MCP_SERVERS, {});
  const servers = loaded && typeof loaded === 'object' ? loaded : {};
  const initialDone = await loadItem<boolean>(StorageKey.MCP_INTERNAL_SERVERS_MIGRATION_V1, false);
  const browserDone = await loadItem<boolean>(StorageKey.MCP_INTERNAL_BROWSER_MIGRATION_V3, false);
  const overrides = await loadItem<LegacyServerOverrides>(StorageKey.MCP_INTERNAL_OVERRIDES, {});
  const packages: string[] = [];
  for (const descriptor of SHIPPED_MCP_SERVERS) {
    const existing = Object.values(servers).filter(stored => isLegacyShippedRecord(stored, descriptor));
    const needsExisting = await Promise.all(existing.map(async stored => {
      if (stored.disabled === true) return false;
      if (!stored.rootPath || pointsAtRelativeShippedPackageCopy(stored, descriptor)) return true;
      return pointsAtInstallationPackage(stored, descriptor);
    }));
    const maySeed = initialDone !== true || (descriptor.packageDirectory === 'browser' && browserDone !== true);
    const needsSeed = maySeed && existing.length === 0
      && !Object.prototype.hasOwnProperty.call(servers, descriptor.defaultName)
      && overrides?.[descriptor.defaultName]?.disabled !== true;
    if (needsExisting.some(Boolean) || needsSeed) packages.push(descriptor.packageDirectory);
  }
  await ensureShippedWorkspacePackages(getWorkspaceDataDir(), undefined, packages);
}

/** Provision and upgrade shipped packages without synthetic runtime injection. */
export function migrateShippedMcpServers(): Promise<void> {
  const workspace = getCurrentWorkspace();
  const existing = migrationsInFlight.get(workspace);
  if (existing) return existing;
  const migrationInFlight = (async () => {
    try {
      await repairBuiltInApps();
      await prepareWorkspacePackageCopies();
      await withServerConfigTurn(async () => {
        await runLegacySeedMigration();
        await runBrowserSeedMigration();
        await runOrdinaryStdioMigration();
        await runShippedServerRootsMigration();
        await runBrowserRecordRepairMigration();
        await runFlujoRecordRepairMigration();
        await runBashRecordRepairMigration();
        await bindWorkspacePackageCopies();
        await removeSavedFlujoAddress();
        await moveRetiredRuntimeHomeDefault();
      });
    } finally {
      migrationsInFlight.delete(workspace);
    }
  })();
  migrationsInFlight.set(workspace, migrationInFlight);
  return migrationInFlight;
}
