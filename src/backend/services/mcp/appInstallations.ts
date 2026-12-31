import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { whoAsks } from '@/backend/services/accounts/workspaceAdminStep';
import { goesOnLater, LastingJobs, type LastingJob } from '@/backend/services/lastingJobs';
import { uploadPath } from '@/backend/services/uploads';
import type { MCPServerConfig, MCPServerSource, MCPStdioConfig } from '@/shared/types/mcp';
import { isInstalling, type AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { StorageKey } from '@/shared/types/storage';
import { copyChangingFile } from '@/utils/copyChangingFile';
import { copyFolder } from '@/utils/copyFolder';
import { isRepositoryGone } from '@/utils/git/repositoryGone';
import { createLogger } from '@/utils/logger';
import { parseRepositoryConfig } from '@/utils/mcp/configparse';
import { folderForRepository, repositoryLink } from '@/utils/mcp/repositoryLink';
import { isPackageRunnerCommand } from '@/utils/mcp/resolveServerCwd';
import { endLeftOverProgram, type StartedProgram } from '@/utils/process/programAtWork';
import { canonicalRealpath } from '@/utils/realpath';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { isNotThere } from '@/utils/transientFileRetry';
import { waitingLine } from '@/utils/waitingLine';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { mcpService } from '.';
import { appCalled } from './appNames';
import { bootConcurrency } from './connectionScheduling';
import { assertRepoHostInstallationAllowed, runInstallerCommand } from './installerCommand';
import { isInside } from './internal/confinement';
import { peekRuntime } from './lifecycleCoordinator';
import { deletedServersWithFiles } from './retiringServers';
import { isAtWork } from './serverBusy';
import { APP_CHANGED } from './unfinishedStart';
import { unpackMcpbArchive } from './mcpb/archive';
import { mcpbRoot, moveDir, pathExists, removeTree } from './mcpb/files';
import { prepareMcpbBundle, removeOldMcpbVersion, type McpbInstallInput, type PreparedMcpbBundle } from './mcpb/install';
import { downloadNews, downloadRepository, inTurn, isAsBrought, isFlujoAppRepo, placeOfFolder, putNewsInPlace, rememberAsBrought, resolveRepoRoot } from './repositoryFolder';
import { letAppsRest } from './restingApps';

const log = createLogger('backend/services/mcp/appInstallations');
const LOOK_AGAIN_MS = 1000;
const LOOK_FOR_CALLS_MS = 100;

interface Installation extends AppInstallation, LastingJob {
  /** The folder of the app, as its settings name it. All apps in it are updated and installed together. */
  folder: string;
  /** Another folder it moves to, because this one belongs to another app. */
  movesTo?: string;
  /** Calls that still run are interrupted. */
  doesNotWait?: boolean;
  /** Where the app comes from. */
  repository?: { url: string; branch?: string; subfolder: string };
  /** What the app starts with once the files of its bundle are there. The bundle lies in the folder of the job. */
  bundle?: Pick<PreparedMcpbBundle, 'program' | 'config'> & { app: string; isUnpacked?: boolean };
  /** The folder of the version before, which is not used any more. */
  before?: string;
  /** The newest state, which is downloaded and not in place yet. */
  news?: string;
  /** The folder whose files change: of the app, or of the whole repository. From then on the apps in there rest. */
  changing?: string;
  /** FLUJO downloaded the files, and nobody else had changed them before this began. */
  isAsBrought?: boolean;
  /** What runs right now. */
  command?: StartedProgram;
  /** It did not work or was stopped. What is left to do is to put the version before back. */
  ending?: 'failed' | 'stopped';
}

const jobs = new LastingJobs<Installation>({
  folder: 'app-installations',
  isAtWork: isInstalling,
  work,
  changed: () => tellChange('connections'),
});
const line = waitingLine('app-installations', { places: bootConcurrency, alwaysEnds: true });
const waitingCalls = (globalThis as typeof globalThis & {
  __flujoInstallationCallWaits?: Map<string, AbortController>;
}).__flujoInstallationCallWaits ??= new Map();

const isSamePlace = (one: string, other: string) => path.relative(one, other) === '';
const logOf = (id: string) => path.join(jobs.folderOf(id), 'log.txt');
const bundleOf = (id: string) => path.join(jobs.folderOf(id), 'bundle.mcpb');

type LocalApp = MCPStdioConfig & { place: string };

async function programsHere(): Promise<MCPStdioConfig[]> {
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(configs.error);
  return configs.filter((config): config is MCPStdioConfig => config.transport === 'stdio');
}

async function localApps(): Promise<LocalApp[]> {
  return Promise.all((await programsHere())
    .filter(config => Boolean(config.rootPath?.trim()))
    .map(async config => ({ ...config, place: await placeOfFolder(config.rootPath!) })));
}

/** The app is saved, but its program is not here: a backup brings no programs. Some programs are fetched at each start. */
export async function lacksItsFiles(app: MCPServerConfig): Promise<boolean> {
  if (app.transport !== 'stdio') return false;
  const { rootPath, source, command, args } = app;
  if (!rootPath?.trim()) return source?.type === 'mcpb';
  if (source?.type === 'registry' || source?.type === 'marketplace' || isPackageRunnerCommand(command, args)) return false;
  return !await pathExists(await placeOfFolder(rootPath));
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
  return appCalled(await localApps(), name);
}

/* The files. */

const copyOf = (area: string) => `${area}.flujo-before`;
const unfinishedOf = (area: string) => `${copyOf(area)}.unfinished`;
const leftOverOf = (area: string) => `${area}.flujo-after`;
const removeLeftOver = (area: string) => removeTree(leftOverOf(area))
  .catch(error => log.warn('What an update left behind is removed with the next one', { area, error }));

/** The folder a repository was downloaded to. An app can stand in a folder of it. */
function downloadFolderOf({ folder, repository }: Pick<Installation, 'folder' | 'repository'>): string {
  const spelled = folder.replace(/\\/g, '/');
  const inside = repository?.subfolder ? `/${repository.subfolder}` : '';
  return inside && spelled.endsWith(inside) ? spelled.slice(0, -inside.length) : folder;
}

/** The folder whose files change: the whole repository, when the app came with one. */
async function areaOf(job: Pick<Installation, 'folder' | 'repository' | 'bundle'>): Promise<string> {
  const place = await placeOfFolder(downloadFolderOf(job));
  if (job.bundle) return place;
  const root = await resolveRepoRoot(place);
  return canonicalRealpath(root && !isFlujoAppRepo(root) ? root : place);
}

/** Keeps the version that works beside the folder. False when that cannot be done, for example on a full disk. */
async function keepCopy(area: string, signal: AbortSignal): Promise<boolean> {
  const unfinished = unfinishedOf(area);
  try {
    await removeTree(unfinished);
    await copyFolder(area, unfinished, signal);
    await removeTree(copyOf(area));
    await moveDir(unfinished, copyOf(area));
    return true;
  } catch (error) {
    await removeTree(unfinished).catch(() => undefined);
    signal.throwIfAborted();
    log.warn('An app is updated without a copy of the version before', { area, error });
    return false;
  }
}

/**
 * Puts the version before back, and the new one aside. False when there is none. What was put aside tells a later FLUJO
 * that this was done, so it is removed when that is written down.
 */
async function goBack(area: string): Promise<boolean> {
  const copy = copyOf(area);
  if (!await pathExists(copy)) return pathExists(leftOverOf(area));
  if (await pathExists(area)) {
    await removeTree(leftOverOf(area));
    await moveDir(area, leftOverOf(area));
  }
  await moveDir(copy, area);
  return true;
}

/** The new version works, so the one before is not needed any more. */
async function dropCopy(area: string): Promise<void> {
  if (!await pathExists(copyOf(area))) return;
  await removeTree(unfinishedOf(area));
  await moveDir(copyOf(area), unfinishedOf(area));
  await removeTree(unfinishedOf(area)).catch(error => log.warn('An old version is removed with the next update', { area, error }));
}

/* The steps. */

/** Unpacks a bundle beside what is there. The app goes on with the version it has. */
async function unpackBundle(job: Installation, bundle: NonNullable<Installation['bundle']>, signal: AbortSignal): Promise<void> {
  if (bundle.isUnpacked) return;
  const files = path.join(jobs.folderOf(job.id), 'files');
  const place = job.movesTo ?? job.folder;
  try {
    await removeTree(files);
    await unpackMcpbArchive(bundleOf(job.id), files, signal);
    if (bundle.program && process.platform !== 'win32') await fs.chmod(path.join(files, bundle.program), 0o755);
    await fs.mkdir(path.dirname(place), { recursive: true });
    await removeTree(place);
    await moveDir(files, place);
  } catch (error) {
    await removeTree(files).catch(() => undefined);
    throw error;
  }
  bundle.isUnpacked = true;
  await jobs.save(job);
}

/** From here on the app is the one in the bundle. */
async function useBundle(job: Installation, { app, config }: NonNullable<Installation['bundle']>): Promise<void> {
  const apps = await appsOf(job.folder);
  const { name } = appCalled(apps, app) ?? apps[0];
  const saved = await mcpService.updateServerConfig(name, config);
  if ('error' in saved) throw new Error(saved.error);
  if (job.movesTo) nowIn(job, job.movesTo);
  job.changing = await areaOf(job);
}

function nowIn(job: Installation, folder: string): void {
  Object.assign(job, { before: job.bundle && job.folder, folder, movesTo: undefined });
}

/** Gets the files. Those of an app that is there already are not touched yet: `news` says what changes them. */
async function download(job: Installation, signal: AbortSignal, onStarted: (program: StartedProgram) => void): Promise<void> {
  if (job.bundle) return unpackBundle(job, job.bundle, signal);
  const place = await placeOfFolder(job.folder);
  const isThere = await pathExists(place);
  if (isThere && !job.isNew && (job.needsInstall || job.kind === 'install')) return;
  if (job.repository && (job.isNew || !isThere)) {
    const { url, branch, subfolder } = job.repository;
    const wanted = downloadFolderOf(job);
    const { folder, news } = await downloadRepository(`${url.replace(/\.git$/, '')}.git`, await placeOfFolder(wanted), branch, { signal, onStarted });
    job.news = news;
    const root = path.posix.join(path.posix.dirname(wanted.replace(/\\/g, '/')), path.basename(folder));
    if (path.basename(folder) !== path.basename(wanted)) await moveNewApps(job, subfolder ? `${root}/${subfolder}` : root);
    return;
  }
  const root = await resolveRepoRoot(place);
  if (!root || isFlujoAppRepo(root)) throw new Error(`Not a git repository: ${place}`);
  job.news = await inTurn(await canonicalRealpath(root), () => downloadNews(root, { signal, onStarted }), signal);
}

async function checkFolder(job: Installation, area: string): Promise<void> {
  const place = await placeOfFolder(job.folder);
  if (await canonicalRealpath(place).then(real => isInside(area, real), () => false)) return;
  job.missingFolder = job.repository?.subfolder || job.folder;
  throw new Error(`The repository has no folder ${job.missingFolder}`);
}

/** The folder a new app was to have belongs to another one, so it got one of its own. */
async function moveNewApps(job: Installation, folder: string): Promise<void> {
  const newApps = (await appsOf(job.folder)).filter(app => !app.command?.trim());
  job.movesTo = folder;
  await jobs.save(job);
  for (const { name } of newApps) await mcpService.updateServerConfig(name, { rootPath: folder });
  nowIn(job, folder);
}

/** The old version ends its calls first, unless a person does not want to wait for them. */
async function untilNoneRuns(job: Installation, area: string, signal: AbortSignal, tell: (isInUse: boolean) => Promise<void>): Promise<void> {
  const isInUse = ({ name }: LocalApp) => !job.doesNotWait && isAtWork(name);
  for (;;) {
    const running = (await appsInside(area)).filter(({ name }) => {
      const runtime = peekRuntime(name);
      return mcpService.getClient(name) || runtime?.connectPromise || runtime?.teardownPromise;
    });
    signal.throwIfAborted();
    if (!running.length) return;
    const since = Date.now();
    while (running.some(isInUse)) {
      const pause = new AbortController();
      waitingCalls.set(job.id, pause);
      const onStop = () => pause.abort(signal.reason);
      signal.addEventListener('abort', onStop, { once: true });
      try {
        await delay(LOOK_FOR_CALLS_MS, undefined, { signal: pause.signal }).catch(() => undefined);
      } finally {
        signal.removeEventListener('abort', onStop);
        waitingCalls.delete(job.id);
      }
      signal.throwIfAborted();
      if (!job.doesNotWait && !job.isInUse && Date.now() - since >= LOOK_AGAIN_MS) await tell(true);
    }
    if (job.isInUse || job.doesNotWait) await tell(false);
    const ended = await Promise.all(running.map(app => {
      peekRuntime(app.name)?.endConnect?.abort(APP_CHANGED);
      return mcpService.disconnectServer(app.name, { onlyIf: () => !isInUse(app) });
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
      ...found, name: app.name, rootPath: app.rootPath, args: [...(found as Partial<MCPStdioConfig> | undefined)?.args ?? [], ...app.args ?? []],
      _installCommand: app._installCommand || found?._installCommand, _buildCommand: app._buildCommand || found?._buildCommand,
      env: { ...found?.env, ...variablesIn(example), ...app.env },
    } as Partial<MCPServerConfig>);
    if ('error' in result) throw new Error(result.error);
  }
}

async function startApps(area: string): Promise<boolean> {
  const apps = (await appsInside(area)).filter(({ disabled, command }) => !disabled && command?.trim());
  const started = await Promise.all(apps.map(({ name }) => mcpService.connectServer(name).catch(() => ({ success: false }))));
  return started.every(({ success }) => success);
}

const whyFailed = (error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  return { error: reason, isGone: isRepositoryGone(reason) };
};

async function work(job: Installation, signal: AbortSignal): Promise<void | 'forget'> {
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
  const onStarted = (program: StartedProgram) => { void report({ command: program }).catch(() => undefined); };
  const output = createWriteStream(logOf(job.id), { flags: 'a' }).on('error', error => log.debug('The output of an installation is not kept', { error }));

  try {
    try {
      Object.assign(job, { state: 'waiting', isInUse: undefined });
      tellChange('connections');
      if (job.command) await endLeftOverProgram(job.command);
      const isHalfway = !job.ending && job.changing && (job.step === 'download' || !await pathExists(job.changing));
      if (isHalfway && await goBack(job.changing!)) Object.assign(job, { step: undefined, needsInstall: undefined });
      if (job.movesTo && (await appsOf(job.movesTo)).length) nowIn(job, job.movesTo);
      if (!job.ending && !await hasApp()) {
        const places = await Promise.all([job.folder, job.movesTo ?? job.folder].map(placeOfFolder));
        const inTrash = await Promise.all((await deletedServersWithFiles()).flatMap(({ rootPath }) =>
          rootPath?.trim() ? [placeOfFolder(rootPath).then(deleted => places.some(place => isSamePlace(place, deleted)))] : []));
        if (!inTrash.includes(true)) return 'forget';
        await report({ ending: 'stopped' });
      }
      if (!job.ending) await line.run(async () => {
        if (!job.step || job.step === 'download') {
          await report({ state: 'running', step: 'download' });
          await download(job, signal, onStarted);
          job.command = undefined;
        }
        const area = await areaOf(job);
        await inTurn(area, async () => {
          signal.throwIfAborted();
          if (job.step !== 'start') {
            await report({ changing: area });
            rest(area);
            await untilNoneRuns(job, area, signal, isInUse => report({ isInUse: isInUse || undefined, state: isInUse ? 'waiting' : 'running' }));
          }
          if (job.step === 'download' && job.bundle) await useBundle(job, job.bundle);
          else if (job.step === 'download') {
            await report({ isAsBrought: await isAsBrought(area) });
            await removeLeftOver(area);
            const hasCopy = Boolean(job.news) && (job.isNew || !job.needsInstall) && await keepCopy(area, signal);
            if (!hasCopy) await report({ needsInstall: true });
            signal.throwIfAborted();
            if (job.news) job.keptAs = (await putNewsInPlace(area, job.news)).keptAs ?? job.keptAs;
            await checkFolder(job, area);
            await setUpNewApps(job);
          }
          for (const step of ['install', 'build'] as const) {
            if (job.step === 'start' || (step === 'install' && job.step === 'build')) continue;
            await report({ state: 'running', step, news: undefined });
            const commands = (await appsOf(job.folder)).map(app => ({ serverName: app.name, command: (step === 'install' ? app._installCommand : app._buildCommand)?.trim() }));
            for (const { serverName, command } of commands.filter((entry, index) => entry.command && commands.findIndex(other => other.command === entry.command) === index)) {
              output.write(`$ ${command}\n`);
              const code = await runInstallerCommand(command!, {
                folder: await placeOfFolder(job.folder), selection: { serverName }, signal, onStarted,
                onOutput: text => { output.write(text); },
              });
              job.command = undefined;
              if (code !== 0) throw new Error(`${command} (exit code ${code})`);
            }
          }
          await setUpNewApps(job);
          await dropCopy(area);
          await report({ state: 'running', step: 'start', needsInstall: undefined });
        }, signal);
      }, { signal });
    } catch (error) {
      if (goesOnLater(signal)) return;
      if (!signal.aborted) log.warn('An app could not be installed', { folder: job.folder, kind: job.kind, step: job.step, error });
      await report(signal.aborted ? { ending: 'stopped' } : { ending: 'failed', ...whyFailed(error) });
    }
    if (job.ending) {
      await endUnfinished(job, job.ending);
      if (job.bundle) {
        if (job.movesTo) await removeTree(job.movesTo);
        job.bundle.isUnpacked = false;
      }
      await report({ ending: undefined });
      if (job.changing) await removeLeftOver(job.changing);
    }
  } finally {
    stopLooking();
    output.end();
    letGo();
  }

  if (job.isAsBrought && job.changing && !goesOnLater(signal)) {
    await rememberAsBrought(job.changing).catch(error => log.warn('The files of an app stay when it is deleted', { folder: job.folder, error }));
  }
  const isOn = await startApps(job.changing ?? await placeOfFolder(job.folder));
  if (goesOnLater(signal)) return;
  if (job.before) await startApps(job.before).then(() => removeOldMcpbVersion(job.before!));
  const isInstalled = isInstalling(job);
  if (!isInstalled && isOn && job.kind === 'install' && !job.isNew) job.needsInstall = undefined;
  const isWorthTelling = job.state === 'failed' || job.needsInstall || (job.keptAs && (await appsOf(job.folder)).length > 0);
  if (!isWorthTelling) return 'forget';
  await report({ step: undefined, changing: undefined, state: isInstalled ? 'finished' : job.state });
}

/** The version before is back, or the row of the app says that the new one is not installed. */
async function endUnfinished(job: Installation, state: 'failed' | 'stopped'): Promise<void> {
  const { changing, step } = job;
  const isBack = changing !== undefined && await goBack(changing).catch(async problem => {
    if (!await pathExists(changing)) throw problem;
    log.warn('The version of an app before its update could not be put back yet', { folder: changing, problem });
    return false;
  });
  Object.assign(job, { state, isInUse: undefined, command: undefined, news: undefined });
  if (isBack) job.keptAs = undefined;
  if (job.isNew || (!isBack && (step === 'install' || step === 'build'))) job.needsInstall = true;
}

/* What people ask for. */

/** A job that is saved goes on by itself, so its bundle lies in its folder before that. */
async function begin(given: Omit<Installation, 'id' | 'state' | 'startedBy'> & Partial<Pick<Installation, 'state'>>, before?: Installation, bundleFile?: string): Promise<Installation> {
  const job: Installation = { id: randomUUID(), state: 'waiting', ...await whoAsks(), ...given };
  if (bundleFile) {
    await fs.mkdir(jobs.folderOf(job.id), { recursive: true });
    await fs.link(bundleFile, bundleOf(job.id)).catch(() => copyChangingFile(bundleFile, bundleOf(job.id)));
  }
  await jobs.save(job);
  if (before) await jobs.remove(before.id);
  return job;
}

const asking = <Result>(folder: string, work: () => Promise<Result>) => inTurn(`installation of ${folder}`, work);

/** Updates an app that FLUJO downloaded, or installs and builds it again. One that is at work already goes on, and with `doesNotWait` it interrupts the calls it waits for. */
export async function startInstallation(name: string, kind: AppInstallation['kind'], { doesNotWait }: { doesNotWait?: boolean } = {}): Promise<boolean> {
  const app = await localApp(name);
  if (!app) return false;
  await assertHostAccess('github-install');
  await assertRepoHostInstallationAllowed(app.place, { serverName: name });
  await asking(app.place, async () => {
    const before = await jobOf(app.rootPath!);
    if (before && isInstalling(before)) {
      if (doesNotWait && !before.doesNotWait) {
        before.doesNotWait = true;
        if (before.isInUse) {
          Object.assign(before, { isInUse: undefined, state: 'running' });
          tellChange('connections');
        }
        waitingCalls.get(before.id)?.abort();
      }
      return;
    }
    const source = app.source?.type === 'github' ? app.source : undefined;
    const repository = before?.repository ?? (source && { url: source.repositoryUrl, branch: source.ref, subfolder: source.subdirectory ?? '' });
    const { needsInstall, isNew, keptAs } = before ?? {};
    await jobs.start(await begin({
      kind: needsInstall ? before!.kind : kind, folder: app.rootPath!, repository, bundle: before?.bundle, movesTo: before?.bundle && before.movesTo, needsInstall, isNew, keptAs: needsInstall ? keptAs : undefined,
      ...(doesNotWait ? { doesNotWait } : {}),
    }, before, before?.bundle && bundleOf(before.id)));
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

export type UnfinishedApp = Partial<MCPStdioConfig> & Required<Pick<MCPStdioConfig, 'name' | 'rootPath'>> & { source: MCPServerSource & { type: 'github' } };

/** Adds an app that could not be downloaded, installed or built. Its row says why, and goes on from there when a person tries again. */
export async function addUnfinishedApp(app: UnfinishedApp, reason: string): Promise<Awaited<ReturnType<typeof mcpService.updateServerConfig>>> {
  const { rootPath: folder, source: { repositoryUrl, ref, subdirectory } } = app;
  const place = await placeOfFolder(folder);
  return asking(place, async () => {
    const letGo = letAppsRest(place);
    try {
      const added = await mcpService.updateServerConfig(app.name, app, { add: true });
      if (!('error' in added)) {
        await begin({
          kind: 'install', isNew: true, needsInstall: true, state: 'failed', ...whyFailed(reason),
          folder, repository: { url: repositoryUrl, branch: ref, subfolder: subdirectory ?? '' },
        }, await jobOf(folder));
        tellChange('connections');
      }
      return added;
    } finally {
      letGo();
    }
  });
}

/** Adds the app in a bundle that was uploaded and reviewed, or brings the one that is here to its version. */
export const installFromBundle = (uploadId: string, input: Omit<McpbInstallInput, 'file'>): Promise<{ serverName: string; isNew: boolean }> => asking(mcpbRoot(), async () => {
  const file = uploadPath(uploadId);
  const onTheirWay = (await jobs.loadAll()).flatMap(({ movesTo }) => movesTo ?? []);
  const { askedName, existing, installDir, program, config } = await prepareMcpbBundle({ ...input, file }, onTheirWay);
  const running = existing?.rootPath ? await jobOf(existing.rootPath) : undefined;
  if (running) await jobs.stop(running.id);
  const before = running && await jobs.load(running.id);
  const app = existing?.rootPath ? existing
    : existing ? await mcpService.updateServerConfig(existing.name, { rootPath: installDir })
    : await mcpService.updateServerConfig(askedName, { ...config, name: askedName, command: '', args: [] }, { addBeside: true });
  if (!('transport' in app)) throw new Error(app.error);
  const folder = (await localApp(app.name))?.rootPath ?? installDir;
  const isNew = !existing?.rootPath || before?.isNew;
  const job = await begin({
    kind: isNew ? 'install' : 'update', isNew, needsInstall: before?.needsInstall,
    folder, movesTo: folder === installDir ? undefined : installDir, bundle: { app: app.name, program, config },
  }, before, file);
  await jobs.start(job);
  await removeTree(file).catch(error => log.warn('The uploaded file of a bundle was not removed yet', { file, error }));
  return { serverName: app.name, isNew: !existing };
});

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
  const file = job && await fs.open(logOf(job.id)).catch(error => { if (isNotThere(error)) return undefined; throw error; });
  if (!file) return { text: '', next: 0 };
  try {
    const { size } = await file.stat();
    const start = from <= size ? from : 0;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(size - start), 0, size - start, start);
    return { text: buffer.toString('utf8', 0, bytesRead), next: start + bytesRead };
  } finally {
    await file.close();
  }
}

function stateOfInstallation({ id, kind, state, step, isInUse, error, isGone, missingFolder, keptAs, needsInstall, isNew, bundle }: Installation): AppInstallation {
  return { id, kind, state, step: bundle && step === 'download' ? 'install' : step, isInUse, error, isGone, missingFolder, keptAs, needsInstall, isNew };
}

export async function withInstallations(statuses: AppStatuses): Promise<AppStatuses> {
  const all = await Promise.all((await jobs.loadAll()).map(async job => ({ job, place: await placeOfFolder(job.folder) })));
  const shown = { ...statuses };
  await Promise.all((await programsHere()).filter(({ name }) => shown[name]).map(async app => {
    const place = app.rootPath?.trim() && await placeOfFolder(app.rootPath);
    const job = place ? all.find(entry => isSamePlace(entry.place, place))?.job : undefined;
    const isBundle = app.source?.type === 'mcpb';
    const isMissing = (isBundle || app.source?.type === 'github') && !(job && isInstalling(job)) && await lacksItsFiles(app);
    if (!job && !isMissing) return;
    const installation = job ? stateOfInstallation(job) : { id: '', kind: 'install', state: 'stopped' } as const;
    shown[app.name] = { ...shown[app.name], installation: isMissing ? { ...installation, kind: 'install', needsInstall: true, needsFile: isBundle && !job?.bundle } : installation };
  }));
  return shown;
}

/** Ends what goes on in a folder nobody needs any more, and forgets it. */
export async function forgetInstallation(folder: string): Promise<void> {
  const job = await jobOf(folder);
  if (!job) return;
  await jobs.remove(job.id);
  if (job.needsInstall) void areaOf(job).then(area => inTurn(area, () => removeTree(copyOf(area)))).catch(error => log.warn('The older version of a removed app stays', { folder, error }));
}

export async function resumeRestoredInstallation(app: MCPServerConfig): Promise<boolean> {
  if (app.transport !== 'stdio' || !app.rootPath?.trim()) return false;
  const initial = await jobOf(app.rootPath);
  if (initial && jobs.isStopping(initial.id)) await jobs.ended(initial.id);
  const job = await jobOf(app.rootPath);
  if (job && isInstalling(job)) return true;
  if (job?.state === 'stopped' && job.needsInstall) {
    await startInstallation(app.name, job.kind)
      .catch(error => log.warn(`Brought ${app.name} back, but could not finish installing it yet`, error));
    return true;
  }
  return false;
}

export const resumeInterruptedInstallations = () => jobs.resumeInterrupted();
export const pauseInstallations = () => jobs.pauseAll();
