import {
  type FleetControlReason, type FleetControlState, type FleetCostHint, type FleetLinkRecord, type FleetLocalDescription,
  type FleetMachineControl, type FleetMachineState, type FleetMachineView, type FleetOverview, type FleetProblem, type FleetProviderAccountView,
  type FleetProviderMachineRef, type FleetRemoteResources, type FleetResourceCounts, type FleetRouteView, type FleetSwarmSummary,
  type SignedFleetMachineCard,
} from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { accountViewsKeptFresh } from './accounts';
import { lastIncomingFleetCallAt } from './activity';
import { isEncryptedRoute, isPlainHomeAddress } from './addressKinds';
import { fleetJson, fleetReachability } from './client';
import { FleetError, problemFrom } from './errors';
import { isDescriptionCurrent, noteDescriptionChanged, startDescribeRead } from './describeFreshness';
import { fleetActivity, recordFleetEvent, startFleetEvents } from './events';
import { fingerprint, getThisMachine, isValidCard, thisMachineId } from './identity';
import { hasOpenInbox } from './inbox';
import { introductionsSoon, introductionsView } from './introductions';
import { getLink, linkName, listLinks, updateLink } from './links';
import { describeManaged } from './machines';
import { machineCardAnswers, routeViews, type RouteView } from './routes';
import { fleetSecretsView } from './sealing';
import { installState } from './store';
import { isAnyUltrateamWorking, listFleetSwarms } from './swarms';

const log = createLogger('backend/services/fleet/overview');

/** Path every machine answers with its own description (scope `read`). */
export const DESCRIBE_PATH = '/api/fleet/local/describe';
const DESCRIBE_TIMEOUT_MS = 10_000;
const DESCRIBE_CACHE_MS = 30_000;
const LOCAL_CACHE_MS = 15_000;
const PART_WAIT_MS = 6_000;
const SLOW_PART_MS = 3_000;
/** A read that has not ended after this long is given up on: the next description starts a fresh one. */
const READ_GIVEN_UP_MS = 10 * PART_WAIT_MS;
/** A description that takes this long: the machine's card is asked meanwhile, so both are known at the time limit. */
const ASK_CARD_AFTER_MS = 2_000;
const TOOL_COUNT_TIMEOUT_MS = 3_000;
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

interface OverviewState {
  peers: Map<string, CachedDescription>;
  inflight: Map<string, { tick: number; work: Promise<CachedDescription> }>;
  local: Map<string, LocalDescriptionRead>;
  parts: Map<string, DescriptionPart>;
}

const shared = (): OverviewState => installState<OverviewState>('overview', () => ({
  peers: new Map(), inflight: new Map(), local: new Map(), parts: new Map(),
}));

/** Forgets cached descriptions (tests, and after a link changes). */
export function forgetFleetDescriptions(machineId?: string): void {
  const state = shared();
  if (machineId) {
    state.peers.delete(machineId);
    noteDescriptionChanged(machineId);
  } else {
    state.peers.clear();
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
}

function partProblem(part: string, error: unknown): FleetProblem {
  const problem = problemFrom(error);
  return { ...problem, message: `The ${part} could not be read.`, detail: problem.detail ?? problem.message };
}

async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(FleetError.of('PEER_TIMEOUT', `${what} took too long.`)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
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

async function readTools(): Promise<{ tools: FleetRemoteResources['tools']; problems: FleetProblem[] }> {
  const { mcpService } = await import('@/backend/services/mcp');
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The tool servers could not be read.', { detail: configs.error });
  const problems: FleetProblem[] = [];
  const tools = await Promise.all(configs.map(async config => {
    if (config.disabled) return { name: config.name, tools: 0, status: 'disabled' };
    const { status } = await mcpService.getServerStatus(config.name);
    if (status !== 'connected') return { name: config.name, tools: 0, status };
    try {
      const listed = await withTimeout(mcpService.listServerTools(config.name), TOOL_COUNT_TIMEOUT_MS, `Listing the tools of ${config.name}`);
      if (listed.error) problems.push(partProblem(`tool list of ${config.name}`, new Error(listed.error)));
      return { name: config.name, tools: listed.tools.length, status };
    } catch (error) {
      problems.push(partProblem(`tool list of ${config.name}`, error));
      return { name: config.name, tools: 0, status };
    }
  }));
  return { tools, problems };
}

async function readChats(): Promise<{ chats: FleetRemoteResources['chats']; total: number; running: number }> {
  const [{ listConversationSummaries }, { getConversationStates }] = await Promise.all([
    import('@/backend/execution/flow/conversationSummaryStore'),
    import('@/backend/execution/flow/conversationStateRegistry'),
  ]);
  const live = getConversationStates();
  const summaries = (await listConversationSummaries()).filter(summary => !summary.personaOwned && !summary.executionExtensionOwned);
  const isRunning = (id: string, status?: string) => Boolean(status && ACTIVE_CHAT.has(status) && ACTIVE_CHAT.has(live.get(id)?.status ?? ''));
  const sorted = [...summaries].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    total: summaries.length,
    running: summaries.filter(summary => isRunning(summary.id, summary.status)).length,
    chats: sorted.slice(0, MAX_CHATS).map(summary => ({
      id: summary.id,
      title: summary.title,
      updatedAt: new Date(summary.updatedAt).toISOString(),
      ...(isRunning(summary.id, summary.status) ? { running: true } : {}),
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
    part(workspace, tick, 'tool servers', readTools, { tools: [], problems: [] }),
    part(workspace, tick, 'chats', readChats, { chats: [], total: 0, running: 0 }),
    part(workspace, tick, 'personas', readPersonas, []),
    part(workspace, tick, 'meetings', readMeetings, { meetings: [], total: 0 }),
    part(workspace, tick, 'swarms', async () => listFleetSwarms({ machineId: await thisMachineId() }), []),
    part(workspace, tick, 'teams at work', isAnyUltrateamWorking, true),
  ]);
  const parts = [models, agents, toolServers, chats, personas, meetings, swarms, teamsAtWork];
  const problems = [...parts.flatMap(answer => answer.problem ?? []), ...toolServers.value.problems];
  const stillReading = parts.flatMap(answer => answer.stillReading ?? []);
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
  return {
    ...signed,
    busy: await isWorking(teamsAtWork),
    counts,
    resources: {
      models: models.value, agents: agents.value, tools, chats: chats.value.chats, personas: personas.value, meetings: meetings.value.meetings, older,
    },
    swarms: swarms.value,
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
  const entry: LocalDescriptionRead = { tick, startedAt: Date.now() };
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

/** Keeps the stored card fresh (name, addresses, version) when the peer's own signed card says something newer. */
async function refreshCard(link: FleetLinkRecord, signed: SignedFleetMachineCard): Promise<void> {
  const card = signed.card;
  if (!isValidCard(card, signed.signature) || card.machineId !== link.machineId || card.publicKey !== link.card.publicKey) return;
  if (Date.parse(card.issuedAt) <= Date.parse(link.card.issuedAt) || JSON.stringify(card) === JSON.stringify(link.card)) return;
  await updateLink(link.machineId, current => ({ ...current, card })).catch(error => log.warn(`Could not keep the card of ${link.machineId}`, error));
}

/** The peer's description, at most every 30 seconds; never wakes a machine (status read). */
async function describePeer(link: FleetLinkRecord, force = false): Promise<CachedDescription> {
  const state = shared();
  const cached = state.peers.get(link.machineId);
  if (!force && cached && Date.now() - cached.at < DESCRIBE_CACHE_MS && isDescriptionCurrent(cached.tick, link.machineId)) return cached;
  const running = state.inflight.get(link.machineId);
  if (running && isDescriptionCurrent(running.tick, link.machineId)) return running.work;
  const tick = startDescribeRead();
  const work = (async (): Promise<CachedDescription> => {
    let card: Promise<boolean> | undefined;
    const askCard = () => (card ??= machineCardAnswers(link));
    const timer = cached?.value ? setTimeout(askCard, ASK_CARD_AFTER_MS) : undefined;
    try {
      const value = await fleetJson<FleetLocalDescription>(link.machineId, DESCRIBE_PATH, {
        background: true, timeoutMs: DESCRIBE_TIMEOUT_MS, signal: AbortSignal.timeout(DESCRIBE_TIMEOUT_MS + 2_000),
      });
      await refreshCard(link, value);
      const at = Date.now();
      return { at, tick, value, valueAt: at };
    } catch (error) {
      const problem = problemFrom(error);
      if (!cached?.value) return { at: Date.now(), tick, problem };
      const slow = problem.code === 'PEER_TIMEOUT' && await askCard();
      return { at: Date.now(), tick, value: cached.value, valueAt: cached.valueAt ?? cached.at, problem, ...(slow ? { slow } : {}) };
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
  const notManaged = no('not-managed', 'Fleet did not create this machine, so it cannot switch it on or off, resize or delete it. Do that where it runs.');
  const unreachable = no('unreachable', 'That machine cannot be reached right now.');
  const notRunning = no('not-running', 'It is not running right now.');
  const reachable = state === 'online';
  const canWake = managed && ASLEEP.has(state) && state !== 'deleting' && state !== 'creating';
  const fixedDisk = link.managed?.provider === 'runpod' && link.managed.resources.storage === 'machine-disk';
  return {
    open: !link.scopesHeld.includes('impersonate')
      ? no('no-impersonate', 'That machine does not let this one open it. On that machine, allow "Open it in a browser" for this one in Fleet.')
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
      : no('no-copy-scope', 'That machine does not accept copies from this one. On that machine, allow "Change settings" for this one in Fleet (and "Copy logins" to send keys and logins too).'),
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

const isoTime = (at: number | undefined) => (at === undefined ? undefined : new Date(at).toISOString());

/** The addresses this FLUJO knows for the machine, with what happened on each. */
function routesOf(link: FleetLinkRecord): FleetRouteView[] {
  return routeViews(link).map(({ checkedAt, answeredAt, ...view }) => {
    const checked = isoTime(checkedAt);
    const answered = isoTime(answeredAt);
    return { ...view, ...(checked ? { checkedAt: checked } : {}), ...(answered ? { answeredAt: answered } : {}) };
  });
}

/** Why the machine is called, or keeps its open line here, over plain http on the home network, when that is so. */
function homeNetworkNotEncrypted(link: FleetLinkRecord): FleetMachineView['homeNetworkNotEncrypted'] {
  const routes = routeViews(link);
  const inUse = (route: RouteView) => link.card.addresses.includes(route.address) || (route.state !== 'failed' && route.state !== 'mismatch');
  const calledPlain = routes.some(route => isPlainHomeAddress(route.address) && inUse(route));
  const callsPlain = hasOpenInbox(link.machineId) && !hasOpenInbox(link.machineId, { encrypted: true });
  if (!calledPlain && !callsPlain) return undefined;
  if (!link.card.encryptedAddresses) return 'older-version';
  if (routes.some(route => isEncryptedRoute(route.address) && route.state === 'verified')) return undefined;
  return calledPlain ? 'its-address' : 'our-address';
}

/** The view of one linked machine; `describe` reads the peer (cached), unless the machine is known to be asleep. */
export async function machineView(link: FleetLinkRecord, myPublicKey: string, options: { force?: boolean } = {}): Promise<FleetMachineView> {
  let managedState: FleetMachineState | undefined;
  let cost: FleetCostHint | undefined;
  let problem: FleetProblem | undefined;
  if (link.managed) {
    try {
      const described = await describeManaged(link);
      managedState = described.state;
      cost = described.cost;
    } catch (error) {
      problem = problemFrom(error);
    }
  }
  const skipPeer = managedState !== undefined && ASLEEP.has(managedState);
  const peer = skipPeer ? undefined : await describePeer(link, options.force);
  const description = peer?.value;
  const slow = peer?.slow;
  const state: FleetMachineState = peer && (!peer.problem || (slow && (managedState ?? 'unknown') === 'unknown'))
    ? 'online'
    : managedState ?? (peer?.problem && ['PEER_UNREACHABLE', 'PEER_TIMEOUT'].includes(peer.problem.code) ? 'offline' : 'unknown');
  problem ??= slow ? undefined : peer?.problem;
  const reach = fleetReachability(link);
  const notEncrypted = homeNetworkNotEncrypted(link);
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
    ...(description ? { resources: description.counts } : {}),
    ...(slow && peer?.valueAt ? { slowDescriptionAt: new Date(peer.valueAt).toISOString() } : {}),
    ...(description?.stillReading?.length ? { stillReading: true } : {}),
    swarms: description?.swarms ?? [],
    controls: controlsFor(link, state),
    ...(problem ? { problem } : {}),
    fingerprint: fingerprint(myPublicKey, link.card.publicKey),
    ...(notEncrypted ? { homeNetworkNotEncrypted: notEncrypted } : {}),
    routes: routesOf(link),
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
    ...(local.stillReading?.length ? { stillReading: true } : {}),
    ...(local.problems?.length ? { problem: local.problems[0] } : {}),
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

/** Everything the Fleet page shows. Peers are read in parallel, each bounded to 10 seconds and cached 30. */
export async function getFleetOverview(options: { force?: boolean } = {}): Promise<FleetOverview> {
  await startFleetEvents();
  const local = await describeThisMachine();
  const links = await listLinks();
  const [views, accounts, introductions, secrets] = await Promise.all([
    Promise.all(links.map(link => machineView(link, local.card.publicKey, options))),
    accountViews(),
    introductionsView().catch(() => undefined),
    fleetSecretsView(),
  ]);
  const machines = views.map(machine => namedIntroducer(machine, links));
  const swarms: FleetSwarmSummary[] = [...local.swarms];
  const seen = new Set(swarms.map(swarm => `${swarm.machineId}:${swarm.swarmId}`));
  for (const machine of machines) {
    for (const swarm of machine.swarms) {
      const key = `${swarm.machineId}:${swarm.swarmId}`;
      if (!seen.has(key)) { seen.add(key); swarms.push(swarm); }
    }
  }
  introductionsSoon();
  return { thisMachine: thisMachineView(local), machines, accounts, swarms, events: fleetActivity(), ...(introductions ? { introductions } : {}), secrets };
}
