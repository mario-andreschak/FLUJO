import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  readChoice, readJson, versionsFolder, writeChoice, writeJson, type Version,
} from '../../../../bin/versions.mjs';
import { runningChatsWith, workspacesWithConversations } from '@/backend/execution/flow/conversationStateRegistry';
import type { NewestVersion, VersionNews } from '@/shared/types/newVersions';
import { createLogger, LOG_LEVEL } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { runWithWorkspace } from '@/utils/workspace';
import { fetchBeside, removeVersionsExcept } from './fetchBeside';
import { installationKind, installedBuild, isKeptByLauncher, mayLook, RENEW_BY_HAND, runningBuild, runningVersion } from './installation';
import { findNewest } from './newest';
import { RenewalFailure } from './programs';

const log = createLogger('backend/services/newVersions');
const announce = createLogger('versions', LOG_LEVEL.INFO);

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
  renewal?: { version: string; folder: string };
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
    return changed;
  });
}

const isLater = ({ later }: Saved, version: string) =>
  later?.version === version && (!later.until || Date.parse(later.until) > Date.now());

const chatsAtWork = () => workspacesWithConversations()
  .reduce((count, workspace) => count + runWithWorkspace(workspace, () => runningChatsWith(() => true)), 0);

export async function versionNews(): Promise<VersionNews> {
  const saved = await load();
  const kind = installationKind();
  const choice = isKeptByLauncher() ? await readChoice(getDataDir()) : undefined;
  const newest = saved.lookedFor === runningBuild() ? saved.newest : undefined;
  const canRenew = Boolean(newest) && isKeptByLauncher() && !saved.hasOwnChanges;
  return {
    currentVersion: runningVersion().version,
    kind,
    looks: mayLook(),
    saysNew: mayLook() && saved.saysNew !== false,
    isFirst: saved.saysNew === undefined,
    lookedAt: saved.lookedAt,
    newest,
    isLater: Boolean(newest) && isLater(saved, newest!.version),
    canRenew,
    command: RENEW_BY_HAND[kind],
    renewal: runtime.renewal,
    working: chatsAtWork(),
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

function tellTerminal({ newest, saysNew, later }: Saved): void {
  if (!newest || saysNew === false || isLater({ later }, newest.version)) return;
  const what = newest.changes ? `FLUJO has ${newest.changes} newer changes.` : `FLUJO ${newest.version} is there, this is ${runningVersion().version}.`;
  announce.info(`${what} Renew it on the start page, or with: ${RENEW_BY_HAND[installationKind()]}`);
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

/** Ends the work of this FLUJO the ordinary way, when `once` says so. Its launcher then starts the version chosen here. */
async function startVersion(version: Version, patienceMs: number, once: (start: () => void) => void = start => start()): Promise<void> {
  await writeChoice(getDataDir(), { installed: installedBuild(), use: version, other: runningVersion(), isNew: { patienceMs } });
  runtime.renewal = { version: version.version, step: 'restarting' };
  const { startAgain } = await import('@/backend/init');
  once(startAgain);
}

const inUse = (...versions: Array<Version | undefined>) =>
  versions.flatMap(version => version?.place ? [version.place.split(path.sep)[0]] : []);

/** Fetches a version beside the running one and starts it. Whatever fails, this FLUJO goes on and says why. */
function fetchAndStart(wanted: NewestVersion, later?: Saved['later']): void {
  const { version } = wanted;
  runtime.renewal = { version, step: 'fetching' };
  const folder = `${version}-${randomBytes(3).toString('hex')}`;
  const since = Date.now();
  void (async () => {
    await change(saved => ({ ...saved, saysNew: saved.saysNew ?? true, later, problem: undefined, renewal: { version, folder } }));
    await startVersion({ version, place: await fetchBeside(wanted, folder) }, Math.max(LEAST_PATIENCE_MS, Date.now() - since));
  })().catch(async error => {
    const { reason, message } = RenewalFailure.from(error);
    log.warn(`FLUJO ${version} could not be fetched (${reason}); ${runningVersion().version} goes on`, message);
    const choice = await readChoice(getDataDir());
    await removeVersionsExcept(inUse(runningVersion(), choice?.use, choice?.other));
    await change(saved => ({ ...saved, renewal: undefined, problem: { version, reason, detail: message } }));
    runtime.renewal = undefined;
  });
}

export async function renew(): Promise<void> {
  const { newest, canRenew } = await versionNews();
  if (newest && canRenew && !runtime.renewal) fetchAndStart(newest);
}

/**
 * Starts the version before again; the one left stays quiet, a newer one is said again. A version whose files were replaced
 * since is fetched again, and so is the one npx holds: its next start would replace it. `onceAnswered` waits until the page
 * has its answer: a FLUJO that has just started ends faster than that.
 */
export async function goBack(onceAnswered: (start: () => void) => void): Promise<void> {
  const { other, installed } = await readChoice(getDataDir()) ?? {};
  if (!other || !isKeptByLauncher() || runtime.renewal) return;
  const later = { version: runningVersion().version };
  if (!other.place && (installationKind() === 'npx' || installed !== installedBuild())) return fetchAndStart({ version: other.version, notes: [] }, later);
  await change(saved => ({ ...saved, saysNew: saved.saysNew ?? true, problem: undefined, later }));
  await startVersion(other, LEAST_PATIENCE_MS, onceAnswered);
}

export const sayLater = () => change(({ problem, ...saved }) => {
  const version = problem?.version ?? saved.newest?.version;
  return { ...saved, saysNew: saved.saysNew ?? true, ...(version ? { later: { version, until: new Date(Date.now() + WEEK_MS).toISOString() } } : {}) };
});

export async function sayNew(on: boolean): Promise<void> {
  await change(saved => ({ ...saved, saysNew: on }));
  if (on) await lookOnceADay();
}

/** After a start: says how a renewal ended, notes a version the person installed themselves and removes what nobody can start. */
async function settle(): Promise<void> {
  const dataRoot = getDataDir();
  const running = runningVersion();
  let choice = await readChoice(dataRoot);
  const { renewal } = await load();
  if (choice?.failed) {
    const { failed, ...rest } = choice;
    await change(saved => ({ ...saved, renewal: undefined, problem: { ...failed, reason: 'notStarted' } }));
    await writeChoice(dataRoot, choice = rest);
  } else if (renewal) {
    const isDone = running.place?.startsWith(renewal.folder);
    await change(saved => ({ ...saved, renewal: undefined, problem: isDone ? undefined : { version: renewal.version, reason: 'interrupted', detail: '' } }));
  }
  if (choice && choice.use.place !== running.place) {
    const before = [choice.use, choice.other].find(version => version && version.place !== running.place);
    await writeChoice(dataRoot, choice = { installed: installedBuild(), use: running, other: before });
  }
  await removeVersionsExcept(inUse(running, choice?.use, choice?.other));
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

