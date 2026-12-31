import path from 'node:path';
import { terminalText } from '../../../../bin/terminal-texts.mjs';
import {
  readChoice, readJson, versionsFolder, writeChoice, writeJson, type Choice, type Version,
} from '../../../../bin/versions.mjs';
import { otherInstances } from '../../../../scripts/local-instance.mjs';
import { runningChatsWith, workspacesWithConversations } from '@/backend/execution/flow/conversationStateRegistry';
import { getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, type RuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { readRuntimeEnvironmentFile } from '@/backend/services/runtimeEnvironment';
import { tellNewAddress } from '@/backend/services/theStart';
import type { NewestVersion, VersionNews } from '@/shared/types/newVersions';
import { allWaitingSaves, everythingSaved } from '@/utils/durableSave';
import { isUserEncryptionEnabled } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { runWithWorkspace } from '@/utils/workspace';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { fetchBeside, folderFor, removeVersions, removeVersionsExcept } from './fetchBeside';
import {
  canStartAgain, installationKind, installedBuild, isKeptByLauncher, mayLook, placeOf, renewByHand, runningBuild, runningVersion,
} from './installation';
import { findNewest } from './newest';
import { allowPrograms, endPrograms, RenewalFailure, untilEnded } from './programs';

const log = createLogger('backend/services/newVersions');

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
/** How long a new version may take for its first answer at least: a slow machine starts FLUJO in a few minutes. */
const LEAST_PATIENCE_MS = 10 * 60_000;

/** `versions/news.json`: one answer for the whole installation. */
interface Saved {
  /** Only when the person said so; the notices are on until then. */
  saysNew?: boolean;
  lookedAt?: string;
  /** The FLUJO that looked: what is newer than it says nothing about another one. */
  lookedFor?: string;
  newest?: NewestVersion;
  hasOwnChanges?: boolean;
  /** Without `until`, quiet until the next version. */
  later?: { version: string; until?: string };
  /** `process` is the FLUJO that fetches it. Earlier versions saved only its number. */
  renewal?: { version: string; folder: string; process: RuntimeProcessIdentity | number; isBack: boolean };
  problem?: VersionNews['problem'];
}

interface Runtime {
  saved?: Promise<Saved>;
  timer?: ReturnType<typeof setInterval>;
  looking?: Promise<void>;
  renewal?: VersionNews['renewal'];
}
const runtime = ((globalThis as { __flujoNewVersions?: Runtime }).__flujoNewVersions ??= {});

const newsFile = () => path.join(versionsFolder(getDataDir()), 'news.json');
const load = () => runtime.saved ??= readJson(newsFile()).then(news => (news ?? {}) as Saved);

/** What is in memory counts: a disk that is full or slow to answer does not keep the person from renewing. */
function change(update: (saved: Saved) => Saved): Promise<Saved> {
  return runtime.saved = load().then(async saved => {
    const changed = update(saved);
    await writeJson(newsFile(), changed).catch(error => log.warn('The news about versions could not be saved', error));
    tellChangeEverywhere('versions');
    return changed;
  });
}

function show(renewal: Runtime['renewal']): void {
  runtime.renewal = renewal;
  tellChangeEverywhere('versions');
}

const isLater = ({ later }: Saved, version: string) =>
  later?.version === version && (!later.until || Date.parse(later.until) > Date.now());

const canRenewItself = ({ hasOwnChanges }: Saved) => isKeptByLauncher() && !hasOwnChanges;

/** The chats at work now, by what a restart does to them. */
async function chatsAtWork(): Promise<Pick<VersionNews, 'working' | 'stopping'>> {
  const chats = { working: 0, stopping: 0 };
  for (const workspace of workspacesWithConversations()) {
    await runWithWorkspace(workspace, async () => {
      const count = runningChatsWith(() => true);
      if (count === 0) return;
      const { goesOnAfterRestart } = await import('@/backend/execution/flow/interruptedRun');
      chats[await goesOnAfterRestart() ? 'working' : 'stopping'] += count;
    });
  }
  return chats;
}

export async function versionNews(): Promise<VersionNews> {
  const saved = await load();
  const kind = installationKind();
  const choice = isKeptByLauncher() ? await readChoice(getDataDir()) : undefined;
  const { newest, lookedAt } = saved.lookedFor === runningBuild() ? saved : {};
  return {
    currentVersion: runningVersion().version,
    kind,
    looks: mayLook(),
    saysNew: mayLook() && saved.saysNew !== false,
    isFirst: saved.saysNew === undefined,
    lookedAt,
    newest,
    isLater: Boolean(newest) && isLater(saved, newest!.version),
    canRenew: Boolean(newest) && canRenewItself(saved),
    canStartAgain: canStartAgain(),
    command: renewByHand(kind),
    renewal: runtime.renewal,
    ...await chatsAtWork(),
    asksPassword: await isUserEncryptionEnabled(),
    problem: saved.problem,
    before: choice?.other?.version,
    build: runningBuild(),
  };
}

/** The newest FLUJO this one knows of: its own version, while it has not heard of a newer one. */
export async function newestKnownVersion(): Promise<string> {
  const { currentVersion, newest } = await versionNews();
  return newest?.version ?? currentVersion;
}

function tellTerminal(saved: Saved): void {
  const { newest, saysNew } = saved;
  if (!newest || saysNew === false || isLater(saved, newest.version)) return;
  const what = newest.changes ? terminalText('newerChanges', { count: newest.changes }) : terminalText('newerVersion', { version: newest.version });
  const command = renewByHand();
  console.info(command ? `${what} ${terminalText(canRenewItself(saved) ? 'renewOnPage' : 'renewWith', { command })}` : what);
}

/** Looks now. Without a network nothing changes, and the next look comes within the hour. */
export function lookForNewest(): Promise<void> {
  return runtime.looking ??= (async () => {
    const before = await load();
    const found = await findNewest();
    const now = await change(saved => ({
      ...saved, newest: undefined, hasOwnChanges: undefined, ...found, lookedAt: new Date().toISOString(), lookedFor: runningBuild(),
    }));
    if (now.newest?.version !== before.newest?.version) tellTerminal(now);
  })().finally(() => { runtime.looking = undefined; });
}

async function lookOnceADay(): Promise<void> {
  const { saysNew, lookedAt, lookedFor } = await load();
  if (saysNew === false) return;
  if (lookedFor === runningBuild() && lookedAt && Date.now() - Date.parse(lookedAt) < DAY_MS) return;
  await lookForNewest().catch(error => log.debug('Could not look for a newer version; trying again later', error));
}

type Shown = { version: string; isBack: boolean };
type Once = (start: () => void) => void;

/**
 * Ends the work of this FLUJO the ordinary way, when `once` says so. Its launcher then starts the version chosen by then. What is
 * not saved yet would be lost with it, so it waits for that first.
 */
async function endAndStart(shown: Shown, choose: () => Promise<void>, once: Once = start => start()): Promise<void> {
  await everythingSaved({ stillWaiting: ([{ problem }]) => show({ ...shown, step: 'saving', problem }), signal: untilEnded() });
  await choose();
  tellNewAddress((await readRuntimeEnvironmentFile()).configured);
  show({ ...shown, step: 'restarting' });
  const { startAgain } = await import('@/backend/init');
  once(startAgain);
}

const startVersion = (version: Version, isNew: { patienceMs: number; isBack: boolean }, once?: Once): Promise<void> => endAndStart(
  { version: version.version, isBack: isNew.isBack },
  () => writeChoice(getDataDir(), { installed: installedBuild(), use: version, other: runningVersion(), isNew }),
  once,
);

/** Whatever fails, this FLUJO goes on and says why. */
async function goOn({ version, isBack }: Shown, error: unknown): Promise<void> {
  const { reason, message } = RenewalFailure.from(error);
  log.warn(`FLUJO ${version} is not started (${reason}); ${runningVersion().version} goes on`, message);
  await change(saved => ({ ...saved, renewal: undefined, problem: reason === 'stopped' ? undefined : { version, reason, detail: message, isBack } }));
  show(undefined);
}

/** Fetches a version beside the running one and starts it. */
function fetchAndStart(wanted: NewestVersion, isBack: boolean, later?: Saved['later']): void {
  const { version } = wanted;
  const folder = folderFor(version);
  const since = Date.now();
  show({ version, step: 'fetching', isBack });
  void (async () => {
    const self = await getRuntimeProcessIdentity();
    await change(saved => ({
      ...saved, saysNew: saved.saysNew ?? true, later, problem: undefined, renewal: { version, folder, process: self, isBack },
    }));
    const place = await fetchBeside(wanted, folder);
    await startVersion({ version, place }, { patienceMs: Math.max(LEAST_PATIENCE_MS, Date.now() - since), isBack });
  })().catch(async error => {
    allowPrograms();
    await removeVersions([folder]);
    await goOn({ version, isBack }, error);
  });
}

export async function renew(): Promise<void> {
  const { newest, canRenew } = await versionNews();
  if (newest && canRenew && !runtime.renewal) fetchAndStart(newest, false);
}

/** The person changed their mind while a version is fetched or waits. */
export async function stopFetching(): Promise<void> {
  if (runtime.renewal && runtime.renewal.step !== 'restarting') endPrograms(new RenewalFailure('stopped', ''));
}

/** `onceAnswered` waits until the page has its answer: a FLUJO that has just started ends faster than that. */
async function endWith(shown: Shown, end: (once?: Once) => Promise<void>, onceAnswered: Once): Promise<void> {
  const hasToWait = allWaitingSaves().length > 0;
  const ending = end(hasToWait ? undefined : onceAnswered).catch(error => {
    allowPrograms();
    return goOn(shown, error);
  });
  if (!hasToWait) await ending;
}

/**
 * Starts the same version again, so that what was chosen for the next start counts. `choose` chooses it at the last moment, once
 * nothing stands in the way any more. Answers whether that start comes.
 */
export async function startAnew(onceAnswered: Once, choose = async () => {}): Promise<boolean> {
  if (!canStartAgain() || runtime.renewal) return false;
  const shown = { version: runningVersion().version, isBack: false };
  await endWith(shown, once => endAndStart(shown, choose, once), onceAnswered);
  return Boolean(runtime.renewal);
}

/**
 * Starts the version before again; the one left stays quiet, a newer one is said again. A version whose files were replaced
 * since is fetched again, and so is the one npx holds: its next start would replace it.
 */
export async function goBack(onceAnswered: Once): Promise<void> {
  const { other, installed } = await readChoice(getDataDir()) ?? {};
  if (!other || !isKeptByLauncher() || runtime.renewal) return;
  const later = { version: runningVersion().version };
  if (!other.place && (installationKind() === 'npx' || installed !== installedBuild())) return fetchAndStart({ version: other.version, notes: [] }, true, later);
  await change(saved => ({ ...saved, saysNew: saved.saysNew ?? true, problem: undefined, later }));
  const isNew = { patienceMs: LEAST_PATIENCE_MS, isBack: true };
  await endWith({ version: other.version, isBack: true }, once => startVersion(other, isNew, once), onceAnswered);
}

export const sayLater = () => change(({ problem, ...saved }) => {
  const version = saved.newest?.version ?? problem?.version;
  return { ...saved, saysNew: saved.saysNew ?? true, ...(version ? { later: { version, until: new Date(Date.now() + WEEK_MS).toISOString() } } : {}) };
});

export async function sayNew(on: boolean): Promise<void> {
  await change(saved => ({ ...saved, saysNew: on }));
  if (on) await lookOnceADay();
}

/** The version that did not start. Its launcher says so in the choice, unless the disk did not take that. */
function failedIn(choice: Choice | undefined, isRunning: (version: Version) => boolean): Choice['failed'] {
  if (!choice || choice.failed || !choice.isNew || isRunning(choice.use) || choice.installed !== installedBuild()) return choice?.failed;
  return { version: choice.use.version, detail: '', isBack: choice.isNew.isBack };
}

/** After a start: says how a renewal ended, notes a version the person installed themselves and removes what nobody can start. */
async function settle(): Promise<void> {
  const dataRoot = getDataDir();
  const running = runningVersion();
  const isRunning = ({ version, place }: Version) => place === running.place && (Boolean(place) || version === running.version);
  const choice = await readChoice(dataRoot);
  const { renewal } = await load();
  const failed = failedIn(choice, isRunning);
  const fetching = typeof renewal?.process === 'number' ? { pid: renewal.process } : renewal?.process;
  const isFetchedElsewhere = renewal && fetching && fetching.pid !== process.pid && await isRuntimeProcessIdentityAlive(fetching);
  if (failed) {
    const { version, detail, isBack = false } = failed;
    await change(saved => ({ ...saved, renewal: undefined, problem: { version, detail, isBack, reason: 'notStarted' } }));
  } else if (renewal && !isFetchedElsewhere) {
    const { version, isBack } = renewal;
    const isDone = running.place?.startsWith(renewal.folder);
    await change(saved => ({ ...saved, renewal: undefined, problem: isDone ? undefined : { version, isBack, reason: 'interrupted', detail: '' } }));
  }
  const left = [choice?.use, choice?.other].find(version => version && !isRunning(version));
  const before = failed && !failed.isBack ? undefined : left;
  if (choice && (failed || !isRunning(choice.use))) await writeChoice(dataRoot, { installed: installedBuild(), use: running, other: before });
  const others = await otherInstances({ dataRoot });
  await removeVersionsExcept([running.place, before?.place, isFetchedElsewhere ? renewal.folder : undefined, ...others.map(({ appRoot }) => placeOf(appRoot))]);
}

export async function startNewVersions(): Promise<void> {
  if (isKeptByLauncher()) await settle();
  if (!mayLook() || runtime.timer) return;
  runtime.timer = setInterval(() => { void lookOnceADay(); }, HOUR_MS);
  runtime.timer.unref();
  const saved = await load();
  if (saved.lookedFor === runningBuild()) tellTerminal(saved);
  await lookOnceADay();
}

