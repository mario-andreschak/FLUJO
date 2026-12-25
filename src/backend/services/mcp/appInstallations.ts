import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { goesOnLater, LastingJobs, type LastingJob } from '@/backend/services/lastingJobs';
import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import { isInstalling, type AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { StorageKey } from '@/shared/types/storage';
import { copyFolder } from '@/utils/copyFolder';
import { createLogger } from '@/utils/logger';
import { parseRepositoryConfig } from '@/utils/mcp/configparse';
import { folderForRepository, repositoryLink } from '@/utils/mcp/repositoryLink';
import { endLeftOverProgram, type StartedProgram } from '@/utils/process/programAtWork';
import { canonicalRealpath } from '@/utils/realpath';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { isNotThere } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { mcpService } from '.';
import { bootConcurrency } from './connectionScheduling';
import { assertRepoHostInstallationAllowed, runInstallerCommand } from './installerCommand';
import { isInside } from './internal/confinement';
import { peekRuntime, waitUntilUnused } from './lifecycleCoordinator';
import { moveDir, pathExists, removeTree } from './mcpb/files';
import { downloadNews, downloadRepository, inTurn, isFlujoAppRepo, placeOfFolder, putNewsInPlace, resolveRepoRoot } from './repositoryFolder';
import { letAppsRest } from './restingApps';

const log = createLogger('backend/services/mcp/appInstallations');
const LOOK_AGAIN_MS = 1000;

interface Installation extends AppInstallation, LastingJob {
  /** The folder of the app, as its settings name it. All apps in it are updated and installed together. */
  folder: string;
  /** Another folder it moves to, because this one belongs to another app. */
  movesTo?: string;
  /** Where the app comes from. */
  repository?: { url: string; branch?: string; subfolder: string };
  /** The newest state, which is downloaded and not in place yet. */
  news?: string;
  /** The folder whose files change: of the app, or of the whole repository. From then on the apps in there rest. */
  changing?: string;
  /** What runs right now. */
  command?: StartedProgram;
}

const jobs = new LastingJobs<Installation>({
  folder: 'app-installations',
  isAtWork: isInstalling,
  work,
  changed: () => tellChange('servers'),
});
const line = waitingLine('app-installations', { places: bootConcurrency, alwaysEnds: true });

const isSamePlace = (one: string, other: string) => path.relative(one, other) === '';
const logOf = (id: string) => path.join(jobs.folderOf(id), 'log.txt');

type LocalApp = MCPStdioConfig & { place: string };

async function localApps(): Promise<LocalApp[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error);
  return Promise.all(configs
    .filter((config): config is MCPStdioConfig => config.transport === 'stdio' && Boolean(config.rootPath?.trim()))
    .map(async config => ({ ...config, place: await placeOfFolder(config.rootPath!) })));
}

async function appsOf(folder: string): Promise<LocalApp[]> {
  const place = await placeOfFolder(folder);
  return (await localApps()).filter(app => isSamePlace(app.place, place));
}

async function appsInside(area: string): Promise<LocalApp[]> {
  const real = await canonicalRealpath(area).catch(() => area);
  const inside = await Promise.all((await localApps()).map(async app =>
    isInside(real, await canonicalRealpath(app.place).catch(() => app.place)) ? app : []));
  return inside.flat();
}

async function jobOf(folder: string): Promise<Installation | undefined> {
  const place = await placeOfFolder(folder);
  for (const job of await jobs.loadAll()) if (isSamePlace(await placeOfFolder(job.folder), place)) return job;
  return undefined;
}

async function localApp(name: string): Promise<LocalApp | undefined> {
  return (await localApps()).find(app => app.name === name);
}

/* The files. */

const copyOf = (area: string) => `${area}.flujo-before`;
const leftOverOf = (area: string) => `${area}.flujo-after`;
const removeLeftOver = (area: string) => removeTree(leftOverOf(area))
  .catch(error => log.warn('What an update left behind is removed with the next one', { area, error }));

/** Keeps the version that works beside the folder. False when that cannot be done, for example on a full disk. */
async function keepCopy(area: string, signal: AbortSignal): Promise<boolean> {
  const unfinished = `${copyOf(area)}.unfinished`;
  try {
    await removeTree(unfinished);
    await copyFolder(area, unfinished, signal);
    await moveDir(unfinished, copyOf(area));
    return true;
  } catch (error) {
    await removeTree(unfinished).catch(() => undefined);
    signal.throwIfAborted();
    log.warn('An app is updated without a copy of the version before', { area, error });
    return false;
  }
}

/** Puts the version before back. False when there is none. */
async function goBack(area: string): Promise<boolean> {
  const copy = copyOf(area);
  if (!await pathExists(copy)) return false;
  await removeTree(leftOverOf(area));
  if (await pathExists(area)) await moveDir(area, leftOverOf(area));
  await moveDir(copy, area);
  await removeLeftOver(area);
  return true;
}

/** The new version works, so the one before is not needed any more. */
async function dropCopy(area: string): Promise<void> {
  if (!await pathExists(copyOf(area))) return;
  await removeTree(leftOverOf(area));
  await moveDir(copyOf(area), leftOverOf(area));
  await removeLeftOver(area);
}

/* The steps. */

/** Gets the files. Those of an app that is there already are not touched yet: `news` says what changes them. */
async function download(job: Installation, signal: AbortSignal): Promise<void> {
  const place = await placeOfFolder(job.folder);
  const isThere = await pathExists(place);
  if (isThere && (job.needsInstall || (job.kind === 'install' && !job.isNew))) return;
  if (job.repository && (job.isNew || !isThere)) {
    const { url, branch, subfolder } = job.repository;
    const wanted = subfolder ? job.folder.replace(/\\/g, '/').slice(0, -subfolder.length - 1) : job.folder;
    const { folder, news } = await downloadRepository(`${url}.git`, await placeOfFolder(wanted), branch, signal);
    job.news = news;
    const root = path.posix.join(path.posix.dirname(wanted.replace(/\\/g, '/')), path.basename(folder));
    if (path.basename(folder) !== path.basename(wanted)) await moveNewApps(job, subfolder ? `${root}/${subfolder}` : root);
    const app = await placeOfFolder(job.folder);
    const isInRepository = await canonicalRealpath(app).then(async real => isInside(await canonicalRealpath(folder), real), () => false);
    if (!isInRepository) throw new Error(`${url}: ${subfolder}?`);
    return;
  }
  const root = await resolveRepoRoot(place);
  if (!root || isFlujoAppRepo(root)) throw new Error(`Not a git repository: ${place}`);
  job.news = await inTurn(await canonicalRealpath(root), () => downloadNews(root, { signal }));
}

/** The folder a new app was to have belongs to another one, so it got one of its own. */
async function moveNewApps(job: Installation, folder: string): Promise<void> {
  const newApps = (await appsOf(job.folder)).filter(app => !app.command?.trim());
  job.movesTo = folder;
  await jobs.save(job);
  for (const { name } of newApps) await mcpService.updateServerConfig(name, { rootPath: folder });
  Object.assign(job, { folder, movesTo: undefined });
}

async function untilNoneRuns(area: string, signal: AbortSignal): Promise<void> {
  for (;;) {
    const running = (await appsInside(area)).filter(({ name }) => {
      const runtime = peekRuntime(name);
      return mcpService.getClient(name) || runtime?.connectPromise || runtime?.teardownPromise;
    });
    signal.throwIfAborted();
    if (!running.length) return;
    const ended = await Promise.all(running.map(async ({ name }) => {
      await waitUntilUnused(name);
      return mcpService.disconnectServer(name);
    }));
    if (ended.some(({ success }) => !success)) await delay(LOOK_AGAIN_MS, undefined, { signal });
  }
}

const variablesIn = (text: string): Record<string, string> => Object.fromEntries(text.split('\n')
  .filter(entry => !entry.trim().startsWith('#'))
  .map(entry => entry.split('=').map(part => part.trim()))
  .filter(([name, value]) => name && value)
  .map(([name, ...value]) => [name, value.join('=')]));

/** Finds out how a new app starts and is installed. */
async function setUpNewApps(job: Installation): Promise<void> {
  for (const app of (await appsOf(job.folder)).filter(({ command }) => !command?.trim())) {
    const { config: found } = await parseRepositoryConfig({ repoPath: app.place, repoName: app.givenName ?? app.name });
    const example = await fs.readFile(path.join(app.place, '.env.example'), 'utf8').catch(() => '');
    const result = await mcpService.updateServerConfig(app.name, {
      ...found, name: app.name, rootPath: app.rootPath, env: { ...found?.env, ...variablesIn(example), ...app.env },
    } as Partial<MCPServerConfig>);
    if ('error' in result) throw new Error(result.error);
  }
}

async function startApps(area: string): Promise<boolean> {
  const apps = (await appsInside(area)).filter(({ disabled, command }) => !disabled && command?.trim());
  const started = await Promise.all(apps.map(({ name }) => mcpService.connectServer(name).catch(() => ({ success: false }))));
  return started.every(({ success }) => success);
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

async function work(job: Installation, signal: AbortSignal): Promise<void | 'forget'> {
  const folder = await placeOfFolder(job.folder);
  let letGo = () => {};
  const rest = (area: string) => { letGo(); letGo = letAppsRest(area); };
  if (job.changing) rest(job.changing);
  let saving = Promise.resolve();
  const report = (update: Partial<Installation>) => {
    Object.assign(job, update);
    saving = saving.catch(() => undefined).then(() => jobs.save(job));
    return saving;
  };
  const hasApp = async () => (await Promise.all([job.folder, job.movesTo ?? job.folder].map(appsOf))).flat().length > 0;
  const stopWithoutApp = async () => { if (!await hasApp()) await jobs.stop(job.id); };
  const workspace = getCurrentWorkspace();
  const stopLooking = onStoredChange(change => {
    if (change.workspace !== workspace || change.collection !== StorageKey.MCP_SERVERS) return;
    void runWithWorkspace(workspace, stopWithoutApp).catch(error => log.debug('It is not known whether an app is still there', { error }));
  });
  const output = createWriteStream(logOf(job.id), { flags: 'a' }).on('error', error => log.debug('The output of an installation is not kept', { error }));

  try {
    job.state = 'waiting';
    tellChange('servers');
    if (job.command) await endLeftOverProgram(job.command);
    const isHalfway = job.changing && (job.step === 'download' || !await pathExists(job.changing));
    if (isHalfway && await goBack(job.changing!)) Object.assign(job, { step: undefined, needsInstall: undefined });
    if (job.movesTo && (await appsOf(job.movesTo)).length) Object.assign(job, { folder: job.movesTo, movesTo: undefined });
    if (!await hasApp()) return 'forget';
    await line.run(async () => {
      if (!job.step || job.step === 'download') {
        await report({ state: 'running', step: 'download' });
        await download(job, signal);
      }
      const place = await placeOfFolder(job.folder);
      const root = await resolveRepoRoot(place);
      const area = await canonicalRealpath(root && !isFlujoAppRepo(root) ? root : place);
      await inTurn(area, async () => {
        signal.throwIfAborted();
        if (job.step !== 'start') {
          await report({ changing: area });
          rest(area);
          await untilNoneRuns(area, signal);
        }
        if (job.step === 'download') {
          const hasCopy = Boolean(job.news) && !job.needsInstall && await keepCopy(area, signal);
          if (!hasCopy) await report({ needsInstall: true });
          signal.throwIfAborted();
          if (job.news) job.keptAs = (await putNewsInPlace(area, job.news)).keptAs ?? job.keptAs;
          await setUpNewApps(job);
        }
        for (const step of ['install', 'build'] as const) {
          if (job.step === 'start' || (step === 'install' && job.step === 'build')) continue;
          await report({ state: 'running', step, news: undefined });
          const commands = (await appsOf(job.folder)).map(app => ({ serverName: app.name, command: (step === 'install' ? app._installCommand : app._buildCommand)?.trim() }));
          for (const { serverName, command } of commands.filter((entry, index) => entry.command && commands.findIndex(other => other.command === entry.command) === index)) {
            output.write(`$ ${command}\n`);
            const code = await runInstallerCommand(command!, {
              folder: place, selection: { serverName }, signal,
              onOutput: text => { output.write(text); },
              onStarted: program => { void report({ command: program }).catch(() => undefined); },
            });
            job.command = undefined;
            if (code !== 0) throw new Error(`${command} (exit code ${code})`);
          }
        }
        await dropCopy(area);
        await report({ state: 'running', step: 'start', needsInstall: undefined });
      });
    }, { signal });
  } catch (error) {
    if (goesOnLater(signal)) return;
    if (!signal.aborted) log.warn('An app could not be installed', { folder, kind: job.kind, step: job.step, error });
    await endUnfinished(job, signal.aborted ? undefined : reasonOf(error));
    await report({});
  } finally {
    stopLooking();
    output.end();
    letGo();
  }

  const isOn = await startApps(job.changing ?? folder);
  if (goesOnLater(signal)) return;
  if (isInstalling(job)) job.state = 'finished';
  else if (isOn && job.kind === 'install' && !job.isNew) job.needsInstall = undefined;
  await report({ step: undefined, changing: undefined });
  return job.state === 'failed' || job.needsInstall || (job.keptAs && (await appsOf(job.folder)).length) ? undefined : 'forget';
}

/** The version before is back, or the row of the app says that the new one is not installed. */
async function endUnfinished(job: Installation, error?: string): Promise<void> {
  const { changing, step } = job;
  const isBack = changing !== undefined && await goBack(changing).catch(async problem => {
    if (!await pathExists(changing)) throw problem;
    log.warn('The version of an app before its update could not be put back', { folder: changing, problem });
    await removeTree(copyOf(changing)).catch(() => undefined);
    return false;
  });
  Object.assign(job, { state: error === undefined ? 'stopped' : 'failed', error, command: undefined, news: undefined });
  if (isBack) job.keptAs = undefined;
  if (job.isNew || (!isBack && (step === 'install' || step === 'build'))) job.needsInstall = true;
}

/* What people ask for. */

async function begin(given: Omit<Installation, 'id' | 'state' | 'startedBy'>, before?: Installation): Promise<Installation> {
  const job: Installation = { id: randomUUID(), state: 'waiting', startedBy: currentAccountPrincipal()?.userId, ...given };
  await jobs.save(job);
  if (before) await jobs.remove(before.id);
  return job;
}

const asking = <Result>(folder: string, work: () => Promise<Result>) => inTurn(`installation of ${folder}`, work);

/** Updates an app that FLUJO downloaded, or installs and builds it again. One that is at work already goes on. */
export async function startInstallation(name: string, kind: AppInstallation['kind']): Promise<boolean> {
  const app = await localApp(name);
  if (!app) return false;
  await assertHostAccess('github-install');
  await assertRepoHostInstallationAllowed(app.place, { serverName: name });
  await asking(app.place, async () => {
    const before = await jobOf(app.rootPath!);
    if (before && isInstalling(before)) return;
    const source = app.source?.type === 'github' ? app.source : undefined;
    const repository = before?.repository ?? (source && { url: source.repositoryUrl, branch: source.ref, subfolder: source.subdirectory ?? '' });
    const { needsInstall, isNew, keptAs } = before ?? {};
    await jobs.start(await begin({
      kind: needsInstall ? before!.kind : kind, folder: app.rootPath!, repository, needsInstall, isNew, keptAs: needsInstall ? keptAs : undefined,
    }, before));
  });
  return true;
}

/** Adds the app a link to GitHub leads to, and downloads, installs and starts it. Gives the app as it was added. */
export async function installFromRepository(link: string): Promise<Awaited<ReturnType<typeof mcpService.updateServerConfig>> | null> {
  const repository = repositoryLink(link);
  if (!repository) return null;
  await assertHostAccess('github-install');
  const { url, name, branch, subfolder } = repository;
  const root = folderForRepository(repository);
  const folder = subfolder ? `${root}/${subfolder}` : root;
  const place = await placeOfFolder(folder);
  await assertRepoHostInstallationAllowed(place, {});
  return asking(place, async () => {
    const before = await jobOf(folder);
    const runs = before && isInstalling(before) ? before : undefined;
    const isThere = await pathExists(place);
    const job = runs ?? await begin({
      kind: 'install', isNew: true, folder, repository: { url, branch, subfolder }, changing: isThere ? undefined : place,
    }, before);
    const letGo = isThere ? () => {} : letAppsRest(place);
    try {
      const added = await mcpService.updateServerConfig(subfolder.split('/').pop() || name, {
        name: subfolder.split('/').pop() || name, transport: 'stdio', command: '', args: [], env: {}, rootPath: folder,
        source: { type: 'github', repositoryUrl: url, ...(branch ? { ref: branch } : {}), ...(subfolder ? { subdirectory: subfolder } : {}) },
      }, { addBeside: true });
      if (!('error' in added)) await jobs.start(job);
      else if (!runs) await jobs.remove(job.id);
      return added;
    } catch (error) {
      if (!runs) await jobs.remove(job.id);
      throw error;
    } finally {
      letGo();
    }
  });
}

/** Stops the work, or puts a message about it away. Files that are not installed stay so. */
export async function endInstallation(name: string): Promise<void> {
  const app = await localApp(name);
  const job = app && await jobOf(app.rootPath!);
  if (!job) return;
  if (isInstalling(job)) {
    await jobs.resumeInterrupted();
    void jobs.stop(job.id);
  } else if (!job.needsInstall) await jobs.remove(job.id);
}

/** What the programs wrote after the first `from` bytes. */
export async function readInstallationLog(name: string, from: number): Promise<{ text: string; next: number }> {
  const app = await localApp(name);
  const job = app && await jobOf(app.rootPath!);
  const written = job ? await fs.readFile(logOf(job.id)).catch(error => { if (isNotThere(error)) return Buffer.alloc(0); throw error; }) : Buffer.alloc(0);
  const start = from <= written.length ? from : 0;
  return { text: written.subarray(start).toString('utf8'), next: written.length };
}

export async function withInstallations(statuses: AppStatuses): Promise<AppStatuses> {
  const all = await Promise.all((await jobs.loadAll()).map(async job => ({ job, place: await placeOfFolder(job.folder) })));
  if (!all.length) return statuses;
  const shown = { ...statuses };
  for (const { name, place } of await localApps()) {
    const job = all.find(entry => isSamePlace(entry.place, place))?.job;
    if (!job || !shown[name]) continue;
    const { id, kind, state, step, error, keptAs, needsInstall, isNew } = job;
    shown[name] = { ...shown[name], installation: { id, kind, state, step, error, keptAs, needsInstall, isNew } };
  }
  return shown;
}

/** Ends what goes on in a folder nobody needs any more, and forgets it. */
export async function forgetInstallation(folder: string): Promise<void> {
  const job = await jobOf(folder);
  if (job) await jobs.remove(job.id);
}

export const resumeInterruptedInstallations = () => jobs.resumeInterrupted();
export const pauseInstallations = () => jobs.pauseAll();
