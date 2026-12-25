import { spawn } from 'node:child_process';
import path from 'node:path';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { StorageKey } from '@/shared/types/storage';
import { withNpmDevDependencies } from '@/utils/mcp/npmEnvironment';
import { untilProgramEnds, type ProgramWait } from '@/utils/process/untilProgramEnds';
import { realpath } from '@/utils/realpath';
import { loadItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { assertMcpHostInstallationAllowed, createMcpInstallerEnvironment } from './installerEnvironment';
import { NO_SIGN_OF_LIFE_MINUTES } from './serverSignOfLife';

export type InstallerSelection = { serverName?: unknown } & Pick<StoredInstallerProfile, 'isolation' | 'trustedHost'>;

type StoredInstallerProfile = {
  isolation?: unknown;
  trustedHost?: unknown;
  rootPath?: unknown;
  cwd?: unknown;
  launch?: unknown;
};

/** Refuses to install into a folder of an app that runs isolated or was approved as it is. */
export async function assertRepoHostInstallationAllowed(folder: unknown, selection: InstallerSelection): Promise<void> {
  assertMcpHostInstallationAllowed(selection);
  // Existing clients identify the server by its working directory. Read raw
  // records: config normalization can perform Git probes before admission.
  const stored = await loadItem<Record<string, StoredInstallerProfile>>(StorageKey.MCP_SERVERS, {});
  const canonicalPath = async (value: string) => {
    const absolute = path.isAbsolute(value) ? value : path.resolve(getWorkspaceDataDir(), value);
    return realpath(absolute).catch(() => absolute);
  };
  const requested = typeof folder === 'string' && folder.trim()
    ? await canonicalPath(path.resolve(folder)) : undefined;
  const contains = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  const governed = await Promise.all(Object.entries(stored)
    .filter(([, config]) => config && typeof config === 'object'
      && (config.isolation !== undefined || config.trustedHost !== undefined))
    .map(async ([name, config]) => {
      const launch = config.launch && typeof config.launch === 'object' && 'cwd' in config.launch
        ? config.launch.cwd : undefined;
      const locations = requested ? [config.rootPath, config.cwd, launch]
        .filter((location): location is string => typeof location === 'string' && location.trim() !== '') : [];
      return { name, config, roots: await Promise.all(locations.map(canonicalPath)) };
    }));
  // No asynchronous work follows this current snapshot and global-policy check.
  assertMcpHostInstallationAllowed(selection);
  for (const { name, config, roots } of governed) {
    if (name === selection.serverName) assertMcpHostInstallationAllowed(config);
    // Cover both the server subtree and source-tree install/build parents.
    if (requested && roots.some(root => contains(root, requested) || contains(requested, root))) {
      assertMcpHostInstallationAllowed(config);
    }
  }
}

export interface InstallerCommand extends Pick<ProgramWait, 'onOutput' | 'onStarted'> {
  folder: string;
  env?: Record<string, string>;
  selection?: InstallerSelection;
  signal: AbortSignal;
}

/**
 * Runs a command that installs or builds an app, and gives its exit code. It may take as long as it needs: it is ended
 * only by `signal`, or when it neither wrote anything nor used the processor for an hour.
 */
export async function runInstallerCommand(command: string, { folder, env, selection = {}, signal, onOutput, onStarted }: InstallerCommand): Promise<number | null> {
  await assertHostAccess('github-install');
  await assertRepoHostInstallationAllowed(folder, selection);
  signal.throwIfAborted();
  const child = spawn(command, {
    cwd: folder,
    shell: true,
    env: withNpmDevDependencies(createMcpInstallerEnvironment(), env),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  return untilProgramEnds(child, command, { signal, quietMinutes: NO_SIGN_OF_LIFE_MINUTES, onOutput, onStarted });
}
