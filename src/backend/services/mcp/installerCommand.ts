import { spawn } from 'node:child_process';
import path from 'node:path';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { withNpmDevDependencies } from '@/utils/mcp/npmEnvironment';
import { killProcessTreeAndWait } from '@/utils/process/killProcessTree';
import { programAtWork, type StartedProgram } from '@/utils/process/programAtWork';
import { createProgressSignal, waitWhileProgressing } from '@/utils/progressWait';
import { realpath } from '@/utils/realpath';
import { loadItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { assertMcpHostInstallationAllowed, createMcpInstallerEnvironment } from './installerEnvironment';
import { NO_SIGN_OF_LIFE_MINUTES } from './serverSignOfLife';

const log = createLogger('backend/services/mcp/installerCommand');
const LOOK_FOR_LIFE_EVERY_MS = 60_000;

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

export interface InstallerCommand {
  folder: string;
  env?: Record<string, string>;
  selection?: InstallerSelection;
  signal: AbortSignal;
  onOutput: (text: string, from: 'stdout' | 'stderr') => void;
  /** Called once the command runs, so that a later FLUJO can end it when this one is gone. */
  onStarted?: (program: StartedProgram) => void;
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
  const life = createProgressSignal();
  for (const from of ['stdout', 'stderr'] as const) {
    child[from].setEncoding('utf8');
    child[from].on('data', (text: string) => { life.advance(); onOutput(text, from); });
  }
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  let stop = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = () => { void killProcessTreeAndWait(child).then(() => reject(signal.reason)); };
  });
  signal.addEventListener('abort', stop, { once: true });

  let used = '';
  const lookForLife = child.pid === undefined ? undefined : programAtWork(child.pid);
  const look = async () => {
    const now = await lookForLife!();
    if (now.used !== used) life.advance();
    used = now.used;
    return now.program;
  };
  const isUnknown = (error: unknown) => log.debug('It is not known what an installation is doing', { command, error });
  let isRunning = true;
  if (lookForLife && onStarted) void look().then(program => { if (program && isRunning) onStarted(program); }).catch(isUnknown);
  const looking = lookForLife && setInterval(() => { look().catch(isUnknown); }, LOOK_FOR_LIFE_EVERY_MS);
  try {
    const outcome = await waitWhileProgressing(Promise.race([ended, stopped]), { allowedQuietMs: NO_SIGN_OF_LIFE_MINUTES * 60_000, progress: life });
    signal.throwIfAborted();
    if (outcome.settled) return outcome.value;
    await killProcessTreeAndWait(child);
    throw new Error(`${command}: nothing happened for ${NO_SIGN_OF_LIFE_MINUTES} minutes.`);
  } finally {
    isRunning = false;
    clearInterval(looking);
    signal.removeEventListener('abort', stop);
  }
}
