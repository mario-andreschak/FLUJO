import {
  type FleetControlReason, type FleetControlState, type FleetCostHint, type FleetLinkRecord, type FleetLocalDescription,
  type FleetMachineControl, type FleetMachineState, type FleetMachineView, type FleetOverview, type FleetProblem, type FleetProviderAccountView,
  type FleetProviderMachineRef, type FleetRemoteResources, type FleetResourceCounts, type FleetRouteView, type FleetSwarmSummary,
  type SignedFleetMachineCard,
} from '@/shared/types/fleet';
import { isWorkingChat } from '@/shared/chat/chatNews';
import { compareVersions } from '../../../../bin/versions.mjs';
import { machineFacts } from '@/backend/execution/flow/agentCapacityNow';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { newestKnownVersion } from '@/backend/services/newVersions';
import { measuredFreeMemoryBytes } from '@/utils/freeMemory';
import { isRoomMissing } from '@/utils/diskRoom';
import { createLogger } from '@/utils/logger';
import { inTurn } from '@/utils/shortTurn';
import { getCurrentWorkspace } from '@/utils/workspace';
import { tellChange, tellChangeEverywhere } from '@/utils/workspaceChanges';
import { accountViewsKeptFresh } from './accounts';
import { lastIncomingFleetCallAt } from './activity';
import { isEncryptedRoute, isPlainHomeAddress } from './addressKinds';
import { fleetJson, fleetReachability, machineAnswers } from './client';
import { FleetError, noRoom, problemFrom } from './errors';
import { isDescriptionCurrent, noteDescriptionChanged, startDescribeRead } from './describeFreshness';
import { fleetActivity, recordFleetEvent, startFleetEvents } from './events';
import { fingerprint, getThisMachine, isValidCard, thisMachineId } from './identity';
import { hasOpenInbox } from './inbox';
import { introductionsSoon, introductionsView, leftOutOfIntroductions } from './introductions';
import { lastingWords } from './lastingWords';
import { getLink, linkName, listLinks, updateLink } from './links';
import { describeManaged, recentState, toldOf } from './machines';
import { newestChats } from './newestChats';
import { routeViews } from './routes';
import { fleetSecretsView } from './sealing';
import { installState } from './store';
import { isAnyUltrateamWorking, listFleetSwarms } from './swarms';
import { keepTeams, keepTeamsOnlyOf, teamsSaidLast, type TeamsThere } from './teamsElsewhere';

const log = createLogger('backend/services/fleet/overview');

/** Path every machine answers with its own description (scope `read`). */
export const DESCRIBE_PATH = '/api/fleet/local/describe';
const DESCRIBE_TIMEOUT_MS = 10_000;
const DESCRIBE_CACHE_MS = 30_000;
/** Pages that are open look again before this; an answer older than this is shown with its time. */
const SHOWN_WITH_TIME_MS = 2 * DESCRIBE_CACHE_MS;
const LOCAL_CACHE_MS = 15_000;
const PART_WAIT_MS = 6_000;
const SLOW_PART_MS = 3_000;
/** A read that has not ended after this long is given up on: the next description starts a fresh one. */
const READ_GIVEN_UP_MS = 10 * PART_WAIT_MS;
/** A description that takes this long: the machine's card is asked meanwhile, so both are known at the time limit. */
const ASK_CARD_AFTER_MS = 2_000;
const MAX_CHATS = 200;
const MAX_MEETINGS = 200;
const ACTIVE_CHAT = new Set(['running', 'awaiting_tool_approval', 'paused_debug']);
export const ASLEEP: ReadonlySet<FleetMachineState> = new Set(['sleeping', 'stopping', 'deleting', 'creating', 'failed', 'offline']);

interface CachedDescription {
  at: number;
  /** When the read started (`startDescribeRead`). */
  tick: number;
  value?: FleetLocalDescription;
  valueAt?: number;
  problem?: FleetProblem;
  /** The read ran out of time, but the machine itself answers. */
  slow?: boolean;
}

interface LocalDescriptionRead {
  tick: number;
  startedAt: number;
  at?: number;
  value?: FleetLocalDescription;
  work?: Promise<FleetLocalDescription>;
}

type PartOutcome<T> = { state: 'read'; value: T } | { state: 'failed'; error: unknown } | { state: 'reading' };

interface DescriptionPart<T = unknown> {
  tick: number;
  startedAt: number;
  work?: Promise<PartOutcome<T>>;
  last?: { tick: number; value: T };
}

/** A part as the description shows it: read now, or its last known value with why it is not newer. */
interface PartAnswer<T> {
  value: T;
  stillReading?: string;
  problem?: FleetProblem;
}

/** What came back when a machine and its provider were asked last. */
interface MachineAnswer {
  at: number;
  managed?: { state?: FleetMachineState; cost?: FleetCostHint };
  problem?: FleetProblem;
  peer?: CachedDescription;
}

interface OverviewState {
  peers: Map<string, CachedDescription>;
  answers: Map<string, MachineAnswer>;
  /** Machines that are asked in the background, and workspaces whose next look at this machine is planned. */
  asking: Set<string>;
  inflight: Map<string, { tick: number; work: Promise<CachedDescription> }>;
  local: Map<string, LocalDescriptionRead>;
  parts: Map<string, DescriptionPart>;
}

const shared = (): OverviewState => installState<OverviewState>('overview', () => ({
  peers: new Map(), answers: new Map(), asking: new Set(), inflight: new Map(), local: new Map(), parts: new Map(),
}));

/** Forgets cached descriptions (tests, and after a link changes). */
export function forgetFleetDescriptions(machineId?: string): void {
  const state = shared();
  if (machineId) {
    state.peers.delete(machineId);
    noteDescriptionChanged(machineId);
  } else {
    state.peers.clear();
    state.answers.clear();
    state.local.clear();
    state.parts.clear();
  }
}

/** Keeps a read's answer, unless a later read is kept already or the machine changed after this read started. */
function keepPeerDescription(machineId: string, entry: CachedDescription): void {
  const state = shared();
  const kept = state.peers.get(machineId);
  if ((kept && kept.tick > entry.tick) || !isDescriptionCurrent(entry.tick, machineId)) return;
  state.peers.set(machineId, entry);
  const { stillReading = [], problems = [] } = entry.value ?? {};
  if (entry.value && entry.valueAt === entry.at && !stillReading.includes('swarms') && !problems.some(({ message }) => message === notRead('swarms'))) {
    void keepTeams(machineId, { at: entry.at, teams: entry.value.swarms ?? [] });
  }
}

const notRead = (part: string) => `The ${part} could not be read.`;

function partProblem(part: string, error: unknown): FleetProblem {
  const problem = problemFrom(error);
  return { ...problem, message: notRead(part), detail: problem.detail ?? problem.message };
}

async function readModels(): Promise<FleetRemoteResources['models']> {
  const { loadStoredModels } = await import('@/backend/services/model/storedModels');
  const { models } = await loadStoredModels();
  return models.map(model => ({ id: model.id, name: model.displayName || model.name, ...(model.provider ? { provider: model.provider } : {}) }));
}

async function readAgents(): Promise<FleetRemoteResources['agents']> {
  const { flowService } = await import('@/backend/services/flow');
  return (await flowService.loadFlows()).map(flow => ({ id: flow.id, name: flow.name }));
}

/** The apps with the tools counted when they last ran; those of an app that just started are counted meanwhile. */
async function readTools(): Promise<{ tools: FleetRemoteResources['tools']; problems: FleetProblem[]; isCounting: boolean }> {
  const { mcpService } = await import('@/backend/services/mcp');
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The apps could not be read.', { detail: configs.error });
  const statuses = await mcpService.getAllServerStatuses();
  const problems: FleetProblem[] = [];
  const tools = configs.map(({ name, disabled }) => {
    const app: AppStatus = statuses[name] ?? { status: 'disconnected' };
    if (disabled || app.status !== 'connected') return { name, tools: 0, status: disabled ? 'disabled' : app.status };
    if (app.toolCount === undefined && !app.countingTools) problems.push(partProblem(`tool list of ${name}`, new Error('The app did not list its tools.')));
    return { name, tools: app.toolCount ?? 0, status: app.status };
  });
  return { tools, problems, isCounting: Object.values(statuses).some(app => app.countingTools) };
}

async function readChats(): Promise<{ chats: FleetRemoteResources['chats']; total: number; running: number }> {
  const { chatsInList } = await import('@/backend/execution/flow/conversationList');
  const { rows, chats } = await chatsInList({ state: 'working' }, true);
  const working = new Set(rows.filter(isWorkingChat).map(({ id }) => id));
  const newest = await newestChats(chats, MAX_CHATS);
  return {
    total: newest.total,
    running: working.size,
    chats: newest.summaries.map(summary => ({
      id: summary.id,
      title: summary.title,
      updatedAt: new Date(summary.updatedAt).toISOString(),
      ...(working.has(summary.id) ? { running: true } : {}),
    })),
  };
}

async function readPersonas(): Promise<FleetRemoteResources['personas']> {
  const { listPersonas } = await import('@/backend/services/enduringAgents/store');
  return (await listPersonas()).map(persona => ({ id: persona.id, name: persona.name }));
}

/** The meetings of this machine; a second opinion belongs to the chat it was asked in. */
async function readMeetings(): Promise<{ meetings: NonNullable<FleetRemoteResources['meetings']>; total: number }> {
  const { listMeetingSummaries } = await import('@/backend/services/meetings/store');
  const all = (await listMeetingSummaries()).filter(meeting => meeting.mode !== 'consult').sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    total: all.length,
    meetings: all.slice(0, MAX_MEETINGS).map(meeting => ({
      id: meeting.id,
      title: meeting.title,
      updatedAt: new Date(meeting.updatedAt).toISOString(),
      ...(meeting.status === 'running' ? { running: true } : {}),
    })),
  };
}

async function waitForPart<T>(work: Promise<PartOutcome<T>>, startedAt: number): Promise<PartOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<PartOutcome<T>>((resolve) => {
        timer = setTimeout(() => resolve({ state: 'reading' }), Math.max(0, startedAt + PART_WAIT_MS - Date.now()));
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const canJoin = (read: { tick: number; startedAt: number }) => isDescriptionCurrent(read.tick) && Date.now() - read.startedAt < READ_GIVEN_UP_MS;

async function part<T>(workspace: string, tick: number, name: string, read: () => Promise<T>, empty: T): Promise<PartAnswer<T>> {
  const key = `${workspace}:${name}`;
  const parts = shared().parts as Map<string, DescriptionPart<T>>;
  let entry = parts.get(key);
  if (!entry?.work || !canJoin(entry)) {
    const startedAt = Date.now();
    const work = read().then<PartOutcome<T>, PartOutcome<T>>(value => ({ state: 'read', value }), (error: unknown) => ({ state: 'failed', error }));
    const started: DescriptionPart<T> = { tick, startedAt, work, last: entry?.last };
    entry = started;
    parts.set(key, started);
    void work.then((outcome) => {
      const ms = Date.now() - startedAt;
      if (ms > SLOW_PART_MS) log.info('Fleet: a machine description part was slow', { part: name, ms });
      started.work = undefined;
      const kept = parts.get(key);
      if (outcome.state === 'read' && kept && (kept.last?.tick ?? 0) < tick && isDescriptionCurrent(tick)) kept.last = { tick, value: outcome.value };
    });
  }
  const outcome = await waitForPart(entry.work!, entry.startedAt);
  if (outcome.state === 'read') return { value: outcome.value };
  const value = entry.last ? entry.last.value : empty;
  if (outcome.state === 'reading') return { value, stillReading: name };
  log.warn(`Fleet: the ${name} could not be read for the machine description`, outcome.error);
  return { value, problem: partProblem(name, outcome.error) };
}

/**
 * Whether work is going on here. Running chats are known in memory, and a team's record says whether it works, so no
 * slow part and no older value decides it; while the records are not known, the machine counts as working.
 */
async function isWorking(teams: PartAnswer<boolean>): Promise<boolean> {
  const { countLiveConversations } = await import('@/backend/execution/flow/conversationStateRegistry');
  return countLiveConversations(ACTIVE_CHAT) > 0 || teams.value || Boolean(teams.stillReading || teams.problem);
}

async function buildLocalDescription(workspace: string, tick: number): Promise<FleetLocalDescription> {
  const [signed, models, agents, toolServers, chats, personas, meetings, swarms, teamsAtWork] = await Promise.all([
    getThisMachine(),
    part(workspace, tick, 'models', readModels, []),
    part(workspace, tick, 'agents', readAgents, []),
    part(workspace, tick, 'apps', readTools, { tools: [], problems: [], isCounting: false }),
    part(workspace, tick, 'chats', readChats, { chats: [], total: 0, running: 0 }),
    part(workspace, tick, 'personas', readPersonas, []),
    part(workspace, tick, 'meetings', readMeetings, { meetings: [], total: 0 }),
    part(workspace, tick, 'swarms', async () => listFleetSwarms({ machineId: await thisMachineId() }), []),
    part(workspace, tick, 'teams at work', isAnyUltrateamWorking, true),
  ]);
  const parts = [models, agents, toolServers, chats, personas, meetings, swarms, teamsAtWork];
  const problems = [...parts.flatMap(answer => answer.problem ?? []), ...toolServers.value.problems];
  const stillReading = [...parts.flatMap(answer => answer.stillReading ?? []), ...(toolServers.value.isCounting ? ['tools of the apps'] : [])];
  const { tools } = toolServers.value;
  const counts: FleetResourceCounts = {
    models: models.value.length, agents: agents.value.length, tools: tools.length, chats: chats.value.total, runningChats: chats.value.running,
    personas: personas.value.length, swarms: swarms.value.length,
  };
  const older = {
    chats: chats.value.total - chats.value.chats.length,
    meetings: meetings.value.total - meetings.value.meetings.length,
  };
  const lastCall = lastIncomingFleetCallAt();
  const { goesOnAfterRestart } = await import('@/backend/execution/flow/interruptedRun');
  return {
    ...signed,
    busy: await isWorking(teamsAtWork),
    counts,
    resources: {
      memory: { free: await measuredFreeMemoryBytes(), total: machineFacts().totalMemoryBytes },
      models: models.value, agents: agents.value, tools, chats: chats.value.chats, personas: personas.value, meetings: meetings.value.meetings, older,
    },
    swarms: swarms.value,
    ...(isRoomMissing() ? { diskFull: true as const } : {}),
    goesOnAfterRestart: await goesOnAfterRestart(),
    ...(lastCall ? { lastFleetCallAt: new Date(lastCall).toISOString() } : {}),
    ...(problems.length ? { problems } : {}),
    ...(stillReading.length ? { stillReading } : {}),
  };
}

/**
 * This machine's own description, for `GET /api/fleet/local/describe` and the Fleet page. Reads the workspace the
 * route selected; kept 15 seconds so linked machines polling it cost little. A `fresh` one is read now.
 */
export async function describeThisMachine({ fresh = false }: { fresh?: boolean } = {}): Promise<FleetLocalDescription> {
  const workspace = getCurrentWorkspace();
  const cache = shared().local;
  const hit = fresh ? undefined : cache.get(workspace);
  if (hit?.work && canJoin(hit)) return hit.work;
  if (hit?.value && hit.at !== undefined && Date.now() - hit.at < LOCAL_CACHE_MS && isDescriptionCurrent(hit.tick)) return hit.value;
  const tick = startDescribeRead();
  const last = cache.get(workspace);
  const entry: LocalDescriptionRead = { tick, startedAt: Date.now(), at: last?.at, value: last?.value };
  const work = buildLocalDescription(workspace, tick).then((value) => {
    if (cache.get(workspace) === entry) {
      if (isDescriptionCurrent(tick)) cache.set(workspace, { ...entry, work: undefined, at: Date.now(), value });
      else cache.delete(workspace);
    }
    return value;
  }, (error: unknown) => {
    if (cache.get(workspace) === entry) cache.delete(workspace);
    throw error;
  });
  entry.work = work;
  cache.set(workspace, entry);
  return work;
}

/**
 * What is known of this machine, without waiting. A new look follows when this one is old enough, and the pages hear
 * when it is different.
 */
async function knownThisMachine(): Promise<FleetLocalDescription> {
  const workspace = getCurrentWorkspace();
  const { local, asking } = shared();
  const known = local.get(workspace);
  if (!known?.value) return describeThisMachine();
  const { value, at = 0, tick } = known;
  const look = `this machine in ${workspace}`;
  if (!asking.has(look)) {
    asking.add(look);
    setTimeout(() => {
      void describeThisMachine().then((now) => {
        if (lastingWords(thisMachineView(value)) !== lastingWords(thisMachineView(now))) tellChange('fleet', workspace);
      }).catch(error => log.warn('Fleet: this machine could not be described', error)).finally(() => asking.delete(look));
    }, isDescriptionCurrent(tick) ? Math.max(0, at + LOCAL_CACHE_MS - Date.now()) : 0).unref?.();
  }
  return value;
}

/** Keeps the stored card fresh (name, addresses, version) when the peer's own signed card says something newer. */
async function refreshCard(link: FleetLinkRecord, signed: SignedFleetMachineCard): Promise<void> {
  const card = signed.card;
  if (!isValidCard(card, signed.signature) || card.machineId !== link.machineId || card.publicKey !== link.card.publicKey) return;
  if (Date.parse(card.issuedAt) <= Date.parse(link.card.issuedAt) || JSON.stringify(card) === JSON.stringify(link.card)) return;
  await updateLink(link.machineId, current => ({ ...current, card })).catch(error => log.warn(`Could not keep the card of ${link.machineId}`, error));
}

/**
 * The peer's description, at most every 30 seconds; never wakes a machine (status read). When something was changed
 * there from here, or a person asks, that machine reads it anew too: it keeps what it says of itself for some seconds.
 */
async function describePeer(link: FleetLinkRecord, force = false): Promise<CachedDescription> {
  const state = shared();
  const cached = state.peers.get(link.machineId);
  const isOutOfDate = cached !== undefined && !isDescriptionCurrent(cached.tick, link.machineId);
  if (!force && cached && Date.now() - cached.at < DESCRIBE_CACHE_MS && !isOutOfDate) return cached;
  const running = state.inflight.get(link.machineId);
  if (running && isDescriptionCurrent(running.tick, link.machineId)) return running.work;
  const tick = startDescribeRead();
  const work = (async (): Promise<CachedDescription> => {
    let card: Promise<boolean> | undefined;
    const askCard = () => (card ??= machineAnswers(link));
    const timer = cached?.value ? setTimeout(askCard, ASK_CARD_AFTER_MS) : undefined;
    try {
      const value = await fleetJson<FleetLocalDescription>(link.machineId, force || isOutOfDate ? `${DESCRIBE_PATH}?refresh=1` : DESCRIBE_PATH, {
        background: true, timeoutMs: DESCRIBE_TIMEOUT_MS, signal: AbortSignal.timeout(DESCRIBE_TIMEOUT_MS + 2_000),
      });
      await refreshCard(link, value);
      const at = Date.now();
      return { at, tick, value, valueAt: at };
    } catch (error) {
      const problem = problemFrom(error);
      const slow = problem.code === 'PEER_TIMEOUT' && await askCard();
      const before = cached?.value ? { value: cached.value, valueAt: cached.valueAt ?? cached.at } : {};
      return { at: Date.now(), tick, ...before, problem, ...(slow ? { slow } : {}) };
    } finally {
      clearTimeout(timer);
    }
  })();
  const entry = { tick, work };
  state.inflight.set(link.machineId, entry);
  try {
    const result = await work;
    keepPeerDescription(link.machineId, result);
    return result;
  } finally {
    if (state.inflight.get(link.machineId) === entry) state.inflight.delete(link.machineId);
  }
}

/**
 * What a linked machine offers (names only), read there now and not taken from what it said seconds ago. Wakes a
 * sleeping machine; a `background` read fails instead of sending it anything, because a cloud machine starts as soon
 * as a request reaches its address.
 */
export async function remoteResources(machineId: string, { background = false }: { background?: boolean } = {}): Promise<FleetRemoteResources> {
  const link = background ? await getLink(machineId) : undefined;
  const state = link && (await describeManaged(link)).state;
  if (state && ASLEEP.has(state)) throw FleetError.of('PEER_UNREACHABLE', 'That machine is asleep, and looking again does not wake it.');
  const tick = startDescribeRead();
  const value = await fleetJson<FleetLocalDescription>(machineId, `${DESCRIBE_PATH}?refresh=1`, { background, timeoutMs: DESCRIBE_TIMEOUT_MS * 3 });
  const at = Date.now();
  keepPeerDescription(machineId, { at, tick, value, valueAt: at });
  if (!background) {
    void import('@/backend/services/ultrateam').then(({ wakeWaitingUltrateamMembers }) => wakeWaitingUltrateamMembers()).catch(() => undefined);
  }
  return value.resources;
}

/** The managed machine without its provider-side resource names (kept for cleanup, not shown). */
function managedView(ref: FleetProviderMachineRef): Omit<FleetProviderMachineRef, 'resources'> {
  return {
    provider: ref.provider, accountId: ref.accountId, providerMachineId: ref.providerMachineId, size: ref.size, power: ref.power,
    idleMinutes: ref.idleMinutes, image: ref.image, createdAt: ref.createdAt,
    ...(ref.region ? { region: ref.region } : {}), ...(ref.url ? { url: ref.url } : {}),
  };
}

const yes: FleetControlState = { available: true };
const no = (reason: FleetControlReason, why: string): FleetControlState => ({ available: false, why, reason });

function controlsFor(link: FleetLinkRecord, state: FleetMachineState): Record<FleetMachineControl, FleetControlState> {
  const managed = Boolean(link.managed);
  const notManaged = no('not-managed', 'FLUJO did not make this machine, so it cannot switch it on or off, resize or delete it. Do that where it runs.');
  const unreachable = no('unreachable', 'That machine cannot be reached right now.');
  const notRunning = no('not-running', 'It is not running right now.');
  const reachable = state === 'online';
  const canWake = managed && ASLEEP.has(state) && state !== 'deleting' && state !== 'creating';
  const fixedDisk = link.managed?.provider === 'runpod' && link.managed.resources.storage === 'machine-disk';
  return {
    open: !link.scopesHeld.includes('impersonate')
      ? no('no-impersonate', 'That machine does not let this one open it. On that machine, allow "Open it in a browser" for this one on the page Machines.')
      : reachable || managed ? yes : unreachable,
    wake: !managed ? notManaged : canWake ? yes : no('awake', 'It is already awake.'),
    sleep: !managed ? notManaged : state === 'online' ? yes : notRunning,
    restart: !managed ? notManaged : state === 'online' || state === 'failed' ? yes : notRunning,
    update: !managed ? notManaged : yes,
    resize: !managed ? notManaged : fixedDisk
      ? no('fixed-disk', 'This RunPod machine keeps its data on its own disk, so it cannot change size. Make a new machine of the size you want and copy to it.')
      : yes,
    'set-power': !managed ? notManaged : yes,
    copy: link.scopesHeld.includes('manage')
      ? (reachable || managed ? yes : unreachable)
      : no('no-copy-scope', 'That machine does not accept copies from this one. On that machine, allow "Change settings" for this one on the page Machines (and "Copy logins" to send keys and logins too).'),
    rename: yes,
    unlink: yes,
    delete: !managed ? notManaged : yes,
  };
}

const thisFlujo = no('this-flujo', 'This is the FLUJO you are using.');
const THIS_MACHINE_CONTROLS: Record<FleetMachineControl, FleetControlState> = {
  open: thisFlujo,
  wake: thisFlujo,
  sleep: thisFlujo,
  restart: thisFlujo,
  update: thisFlujo,
  resize: thisFlujo,
  'set-power': thisFlujo,
  copy: thisFlujo,
  rename: yes,
  unlink: thisFlujo,
  delete: thisFlujo,
};

/** Why the machine is called, or keeps its open line here, over plain http on the home network, when that is so. */
function homeNetworkNotEncrypted(link: FleetLinkRecord): FleetMachineView['homeNetworkNotEncrypted'] {
  const routes = routeViews(link);
  const inUse = (route: FleetRouteView) => link.card.addresses.includes(route.address) || (route.state !== 'failed' && route.state !== 'mismatch');
  const calledPlain = routes.some(route => isPlainHomeAddress(route.address) && inUse(route));
  const callsPlain = hasOpenInbox(link.machineId) && !hasOpenInbox(link.machineId, { encrypted: true });
  if (!calledPlain && !callsPlain) return undefined;
  if (!link.card.encryptedAddresses) return 'older-version';
  if (routes.some(route => isEncryptedRoute(route.address) && route.state === 'verified')) return undefined;
  return calledPlain ? 'its-address' : 'our-address';
}

/** While one of these parts is still read, a machine that names no work may be working all the same. */
const WHAT_WORKS_THERE = new Set(['chats', 'swarms', 'teams at work']);
const isWorkStillRead = ({ stillReading }: FleetLocalDescription) => Boolean(stillReading?.some(part => WHAT_WORKS_THERE.has(part)));

const isAsleep = (state: FleetMachineState | undefined) => state !== undefined && ASLEEP.has(state);

/** Asks the provider of a cloud machine and then the machine itself (cached), unless it is known to be asleep. */
async function askMachine(link: FleetLinkRecord, force?: boolean): Promise<MachineAnswer> {
  let answer: Omit<MachineAnswer, 'at'> = {};
  if (link.managed) {
    answer = await describeManaged(link).then(managed => ({ managed }), (error: unknown) => ({ problem: problemFrom(error) }));
  }
  const peer = isAsleep(answer.managed?.state) ? undefined : await describePeer(link, force);
  const complete = { ...answer, peer, at: Date.now() };
  shared().answers.set(link.machineId, complete);
  return complete;
}

/** The view of one linked machine, asked now unless that was done seconds ago. */
export async function machineView(link: FleetLinkRecord, myPublicKey: string, options: { force?: boolean } = {}): Promise<FleetMachineView> {
  const answer = await askMachine(link, options.force);
  return viewOf(link, myPublicKey, answer, (await teamsSaidLast()).get(link.machineId));
}

/**
 * The view of one linked machine from what it said last, without waiting for it. An old answer is asked for again
 * meanwhile, and the pages hear when the new one is different.
 */
function knownMachineView(link: FleetLinkRecord, myPublicKey: string, teams: TeamsThere | undefined): FleetMachineView {
  const { answers, asking } = shared();
  const last = answers.get(link.machineId);
  const managed = link.managed && { ...last?.managed, state: recentState(link.machineId) ?? last?.managed?.state };
  const isCurrent = last && Date.now() - last.at < DESCRIBE_CACHE_MS
    && (isAsleep(managed?.state) || (last.peer && isDescriptionCurrent(last.peer.tick, link.machineId)));
  const view = viewOf(link, myPublicKey, { ...last, managed }, teams);
  const asOf = last && !isCurrent && Date.now() - last.at > SHOWN_WITH_TIME_MS ? new Date(last.at).toISOString() : undefined;
  if (!isCurrent && !asking.has(link.machineId)) {
    asking.add(link.machineId);
    void inTurn(() => machineView(link, myPublicKey)).then((answer) => {
      if (!last || asOf || lastingWords(view) !== lastingWords(answer)) tellChangeEverywhere('fleet');
    }).catch(error => log.warn(`Fleet: ${linkName(link)} could not be asked`, error)).finally(() => asking.delete(link.machineId));
  }
  if (!last) return { ...view, stillReading: true };
  return asOf ? { ...view, asOf } : view;
}

/** The teams of a machine that does not answer are those it named last, with the time of that. */
function teamsOf(peer: MachineAnswer['peer'], state: FleetMachineState, last: TeamsThere | undefined): FleetSwarmSummary[] {
  if (state !== 'offline' && state !== 'unknown') return peer?.value?.swarms ?? [];
  if (!last) return [];
  const asOf = new Date(last.at).toISOString();
  return last.teams.map(team => ({ ...team, asOf }));
}

function viewOf(link: FleetLinkRecord, myPublicKey: string, answer: Omit<MachineAnswer, 'at'>, teams: TeamsThere | undefined): FleetMachineView {
  const { state: managedState, cost } = answer.managed ?? {};
  const peer = isAsleep(managedState) ? undefined : answer.peer;
  const description = peer?.value;
  const slow = peer?.slow;
  const state: FleetMachineState = peer && (!peer.problem || (slow && (managedState ?? 'unknown') === 'unknown'))
    ? 'online'
    : managedState ?? (peer?.problem && ['PEER_UNREACHABLE', 'PEER_TIMEOUT'].includes(peer.problem.code) ? 'offline' : 'unknown');
  const problem = answer.problem ?? (slow ? undefined : peer?.problem) ?? (description?.diskFull ? noRoom() : undefined);
  const reach = fleetReachability(link);
  const notEncrypted = homeNetworkNotEncrypted(link);
  const told = toldOf(link.machineId);
  return {
    machineId: link.machineId,
    name: link.localName || link.card.name,
    kind: link.card.kind,
    isThis: false,
    state,
    route: reach.route,
    flujoVersion: link.card.flujoVersion,
    platform: link.card.platform,
    ...(reach.lastSeenAt ? { lastSeenAt: reach.lastSeenAt } : {}),
    scopesGranted: link.scopesGranted,
    scopesHeld: link.scopesHeld,
    ...(link.managed ? { managed: managedView(link.managed) } : {}),
    ...(cost ? { cost } : {}),
    ...(description ? { resources: description.counts, goesOnAfterRestart: description.goesOnAfterRestart } : {}),
    ...(peer?.slow ? { slowDescriptionAt: new Date(peer.valueAt ?? peer.at).toISOString() } : {}),
    ...(description && isWorkStillRead(description) ? { stillReading: true } : {}),
    swarms: teamsOf(peer, state, teams),
    controls: controlsFor(link, state),
    ...(problem ? { problem } : {}),
    ...(told ? { told } : {}),
    fingerprint: fingerprint(myPublicKey, link.card.publicKey),
    ...(notEncrypted ? { homeNetworkNotEncrypted: notEncrypted } : {}),
    routes: routeViews(link),
    ...(link.introducedBy ? { introducedBy: { machineId: link.introducedBy.machineId, name: link.introducedBy.name } } : {}),
  };
}

/** The FLUJO that introduced a machine, named as this FLUJO names it now (its name then, when it is not linked here). */
function namedIntroducer(machine: FleetMachineView, links: FleetLinkRecord[]): FleetMachineView {
  if (!machine.introducedBy) return machine;
  const introducer = links.find(link => link.machineId === machine.introducedBy?.machineId);
  return introducer ? { ...machine, introducedBy: { machineId: introducer.machineId, name: linkName(introducer) } } : machine;
}

function thisMachineView(local: FleetLocalDescription): FleetMachineView {
  return {
    machineId: local.card.machineId,
    name: local.card.name,
    kind: local.card.kind,
    isThis: true,
    state: 'online',
    route: 'local',
    flujoVersion: local.card.flujoVersion,
    platform: local.card.platform,
    lastSeenAt: new Date().toISOString(),
    scopesGranted: [],
    scopesHeld: [],
    resources: local.counts,
    swarms: local.swarms,
    controls: THIS_MACHINE_CONTROLS,
    ...(isWorkStillRead(local) ? { stillReading: true } : {}),
    ...(isRoomMissing() ? { problem: noRoom() } : local.problems?.length ? { problem: local.problems[0] } : {}),
    fingerprint: fingerprint(local.card.publicKey),
  };
}

async function accountViews(): Promise<FleetProviderAccountView[]> {
  try {
    return await accountViewsKeptFresh();
  } catch (error) {
    const problem = problemFrom(error);
    log.warn('Fleet: the provider accounts could not be read', error);
    recordFleetEvent({ kind: 'problem', text: `Provider accounts: ${problem.message}`, problem });
    return [];
  }
}

/**
 * Everything the Fleet page shows, at once: the machines as they were when they were asked last. With `ask` all of
 * them are asked now, in parallel, each for at most 10 seconds.
 */
export async function getFleetOverview({ ask = false }: { ask?: boolean } = {}): Promise<FleetOverview> {
  await startFleetEvents();
  const local = ask ? await describeThisMachine() : await knownThisMachine();
  const links = await listLinks();
  const [asked, accounts, introductions, secrets, leftOut] = await Promise.all([
    ask ? Promise.all(links.map(link => machineView(link, local.card.publicKey, { force: true }))) : undefined,
    accountViews(),
    introductionsView().catch(() => undefined),
    fleetSecretsView(),
    leftOutOfIntroductions(links).catch((): ReadonlySet<string> => new Set()),
  ]);
  await keepTeamsOnlyOf(new Set(links.map(({ machineId }) => machineId)));
  const teams = await teamsSaidLast();
  const views = asked ?? links.map(link => knownMachineView(link, local.card.publicKey, teams.get(link.machineId)));
  const machines = views.map(machine => namedIntroducer(leftOut.has(machine.machineId) ? { ...machine, notIntroduced: true } : machine, links));
  const swarms: FleetSwarmSummary[] = [...local.swarms];
  const seen = new Set(swarms.map(swarm => `${swarm.machineId}:${swarm.swarmId}`));
  for (const machine of machines) {
    for (const swarm of machine.swarms) {
      const key = `${swarm.machineId}:${swarm.swarmId}`;
      if (!seen.has(key)) { seen.add(key); swarms.push(swarm); }
    }
  }
  introductionsSoon();
  const newest = await newestKnownVersion();
  const withNewer = (machine: FleetMachineView): FleetMachineView =>
    machine.flujoVersion && compareVersions(machine.flujoVersion, newest) < 0 ? { ...machine, newerVersion: newest } : machine;
  return { thisMachine: withNewer(thisMachineView(local)), machines: machines.map(withNewer), accounts, swarms, events: fleetActivity(), ...(introductions ? { introductions } : {}), secrets };
}
