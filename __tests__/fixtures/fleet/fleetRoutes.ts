// Answers FLUJO's fleet routes from the fixture the way the real routes answer, for page tests (mocked fetch) and
// the screenshot script (Playwright page.route). Only erasable TypeScript, so plain Node can load it.
import type { A2APeerView } from '@/shared/types/a2a';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type {
  FleetControlState, FleetCopyRequest, FleetCreationStep, FleetMachineControl, FleetMachineCreationView, FleetMachineView, FleetOverview, FleetProblem,
  FleetKeepInStepChange, FleetKeepInStepView, FleetProvider, FleetReachView, FleetScope, FleetSecretsView, FleetSwarmSummary, FleetUseResult,
} from '@/shared/types/fleet';
import type { FleetFixture } from './fleetFixture';

export interface FleetMockCall {
  method: string;
  path: string;
  /** The query, e.g. `?refresh=1`. */
  search: string;
  body: unknown;
  ownerHeader: boolean;
}

export interface FleetMockAnswer {
  status: number;
  body: unknown;
  /** For a route that answers in lines, each as soon as it is known. */
  lines?: ReadableStream<Uint8Array>;
}

export interface FleetMockOptions {
  empty?: boolean;
  /** GET /api/fleet fails after the first answer (the "couldn't refresh" banner). */
  failRefresh?: boolean;
  /** GET /api/fleet always fails with this problem (the page cannot open), e.g. Fleet's keys locked away. */
  failOverview?: FleetProblem;
  /** POST /api/fleet/links/preview is not there (the words show after linking instead). */
  noPreview?: boolean;
  /** A Modal machine is being made when the page opens (GET /api/fleet/machines lists it). */
  building?: boolean;
  /** The Modal machine being made has already failed when the page opens. */
  buildingFailed?: boolean;
  /** The sleeping Modal worker is waking up. */
  waking?: boolean;
  /** No way in is on yet: invites carry no address until the home network is switched on (`PATCH /api/fleet/reach`). */
  noAddress?: boolean;
  /** Switching on the home network gives no address: this computer has none other computers can use (a phone hotspot). */
  noNetworkAddress?: boolean;
  /** This FLUJO runs in Docker, where only an address a person gives reaches it. */
  insideContainer?: boolean;
  /** The RunPod account works (in the fixture its key was refused). */
  runpodLinked?: boolean;
  /** A machine the page starts fails while booting; only reading the creations again shows it. */
  failCreation?: boolean;
  /** `GET /api/fleet/machines` (sizes, prices, machines being made) fails. */
  failMachinesInfo?: boolean;
  /** This machine does not let this FLUJO run agents and teams there (no `operate` scope held). */
  withoutOperate?: string;
  /** RunPod offers its CPU sizes only, as before it offered "With a GPU". */
  runpodCpuOnly?: boolean;
  /** Controls the server turns off for a machine, by machine id. */
  controlsOff?: Record<string, Partial<Record<FleetMachineControl, FleetControlState>>>;
  /** What is kept in step on every machine when the page opens (nothing by default). */
  inStep?: Partial<FleetKeepInStepView>;
  /** The workspace of a team, by team id, when it is not its machine's default workspace. */
  teamWorkspaces?: Record<string, string>;
  /** `GET /api/ultrateam`: teams of this workspace that finished longer ago than the overview tells. */
  /** The other machine says no folders for a team. */
  tooOldForFolders?: boolean;
  olderTeams?: UltrateamView[];
  /** How Fleet's own keys are protected (`overview.secrets`), e.g. basic protection on a computer without a key store. */
  secrets?: FleetSecretsView;
}

const CREATION_ORDER: FleetCreationStep[] = ['prepare', 'create', 'boot', 'link', 'copy', 'done'];

export interface FleetMock {
  calls: FleetMockCall[];
  overview: () => FleetOverview;
  answer: (method: string, url: string, body: unknown, ownerHeader?: boolean) => FleetMockAnswer | null;
  /** The next invite check answers that the other machine can't be reached (its listener is still starting). */
  failPreviewOnce: () => void;
}

const LOCAL_MODELS = [
  { id: 'mdl-opus', name: 'claude-opus', displayName: 'Claude Opus', provider: 'claude-subscription', adapter: 'claude-cli' },
  { id: 'mdl-gpt', name: 'gpt-6.1', displayName: 'GPT 6.1', provider: 'codex', adapter: 'codex-cli' },
  { id: 'mdl-qwen', name: 'qwen3.5-coder', displayName: 'Qwen 3.5 Coder', provider: 'ollama' },
  { id: 'mdl-agy', name: 'gemini', displayName: 'Gemini (Antigravity)', provider: 'antigravity-cli' },
];
const LOCAL_FLOWS = [{ id: 'flow-research', name: 'Research assistant' }, { id: 'flow-review', name: 'Code reviewer' }];
const LOCAL_SERVERS = [{ name: 'github' }, { name: 'filesystem' }, { name: 'browser' }];

const now = () => new Date().toISOString();

const COLUMNS = { open: 'todo', working: 'doing', review: 'review', done: 'done' } as const;
const TASK_TITLES = ['Collect the old texts', 'Draw the start page', 'Write the prices', 'Check it on a phone', 'Take the photos', 'Set up the shop'];
const MEMBER_STATES: Partial<Record<FleetSwarmSummary['members'][number]['state'], UltrateamView['members'][number]['state']>> = { working: 'working', failed: 'failed', done: 'done' };

/** `GET /api/ultrateam/[teamId]` for a team the overview tells about. */
export function teamViewOf(team: FleetSwarmSummary): UltrateamView {
  const columns = (Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>).flatMap((state) => Array.from({ length: team.tasks[state] }, () => COLUMNS[state]));
  return {
    teamId: team.swarmId, conversationId: team.conversationId ?? 'conv', title: team.title, goal: `${team.title}: ready by Friday, checked by somebody else.`,
    status: team.status === 'paused' || team.status === 'stopped' ? team.status : 'working', createdAt: Date.now() - 3_600_000,
    members: team.members.map(({ name, role, state, model, effort, machineId, currentTask, lastError }, index) => ({
      name, role: index === 0 ? 'lead' : role === 'reviewer' ? 'reviewer' : 'builder', state: MEMBER_STATES[state] ?? 'waiting', childConversationId: `chat-${index}`, turns: 3 + index, unread: 0,
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(machineId ? { machineId } : {}), ...(currentTask ? { instructions: currentTask } : {}), ...(lastError ? { lastError, failures: 3 } : {}),
    })),
    tasks: columns.map((column, index) => ({
      taskId: `part-${index + 1}`, title: TASK_TITLES[index % TASK_TITLES.length], assignee: team.members[index % team.members.length].name, reviewer: team.members.at(-1)!.name, status: column, column,
    })),
    messages: [],
  };
}

const TEAM_EVENTS = [
  { topic: 'message', type: 'message_sent', messageId: 'm1', from: 'Ada', to: 'Grace', audience: 'direct', kind: 'question', text: 'Can you show the prices per month and per year?', at: now() },
  { topic: 'message', type: 'message_sent', messageId: 'm2', from: 'Grace', to: 'Ada', audience: 'direct', kind: 'answer', text: 'Yes, with a switch above the table.', at: now() },
];

/** Most fleet routes: `{ error, problem }` (answers.ts `fleetFailure`, wire.ts `fleetProblemResponse`). */
function fleetFailure(status: number, problem: FleetProblem): FleetMockAnswer {
  return { status, body: { error: problem.message, problem } };
}

/** The machine and account routes: `{ error: problem }` (machineRoutes.ts `fleetFailure`). */
function machineFailure(status: number, problem: FleetProblem): FleetMockAnswer {
  return { status, body: { error: problem } };
}

export function createFleetMock(fixture: FleetFixture, options: FleetMockOptions = {}): FleetMock {
  const calls: FleetMockCall[] = [];
  let overview: FleetOverview = options.empty ? fixture.emptyOverview : fixture.overview;
  if (options.withoutOperate) {
    overview = { ...overview, machines: overview.machines.map((entry) => (entry.machineId === options.withoutOperate ? { ...entry, scopesHeld: entry.scopesHeld.filter((scope) => scope !== 'operate') } : entry)) };
  }
  for (const [machineId, off] of Object.entries(options.controlsOff ?? {})) {
    overview = { ...overview, machines: overview.machines.map((entry) => (entry.machineId === machineId ? { ...entry, controls: { ...entry.controls, ...off } as FleetMachineView['controls'] } : entry)) };
  }
  if (options.secrets) overview = { ...overview, secrets: options.secrets };
  if (options.runpodLinked) {
    overview = { ...overview, accounts: overview.accounts.map((entry) => (entry.provider === 'runpod' ? { ...entry, status: 'linked', problem: undefined } : entry)) };
  }
  if (options.teamWorkspaces) {
    const workspaces = options.teamWorkspaces;
    overview = { ...overview, swarms: overview.swarms.map((swarm) => (workspaces[swarm.swarmId] ? { ...swarm, workspace: workspaces[swarm.swarmId] } : swarm)) };
  }
  if (options.waking) {
    overview = { ...overview, machines: overview.machines.map((entry) => (entry.state === 'sleeping' ? { ...entry, state: 'waking' } : entry)) };
  }
  let peers: A2APeerView[] = options.empty ? [] : fixture.outsideAgents;
  let changes = options.empty ? [] : fixture.changes;
  let introductions = true;
  let overviewReads = 0;
  let previewFailures = 0;
  const networkOn = (view: FleetReachView): FleetReachView => ({
    ...view,
    settings: { ...view.settings, network: true },
    listener: { state: 'on', port: 4210, reach: 'network' },
    ...(options.insideContainer ? { isInsideContainer: true } : {}),
    addresses: options.noNetworkAddress || options.insideContainer ? [] : [{ address: 'http://192.168.1.20:4210', kind: 'network', source: 'network' }],
  });
  let reach: FleetReachView = options.noAddress ? fixture.reach : networkOn(fixture.reach);
  const inviteNow = () => {
    if (!reach.addresses.length) return fixture.inviteNoAddress;
    return options.noAddress ? fixture.inviteNetwork : fixture.invite;
  };
  const allMachines = (): FleetMachineView[] => [overview.thisMachine, ...overview.machines];
  const machine = (id: string) => allMachines().find((entry) => entry.machineId === id) ?? null;
  const failedBuild: FleetMachineCreationView = {
    ...fixture.building, state: 'failed', step: 'link', updatedAt: now(),
    problem: { code: 'MACHINE_BOOT_FAILED', message: 'The new machine never accepted the join code it was started with.', action: 'Make the machine again.', at: now() },
  };
  const inStep = new Map<string, FleetKeepInStepView>();
  let creations: FleetMachineCreationView[] = options.buildingFailed ? [failedBuild] : options.building ? [fixture.building] : [];
  const join = (joined: FleetMachineView) => {
    overview = { ...overview, machines: [...overview.machines.filter((entry) => entry.machineId !== joined.machineId), joined] };
  };
  /** Every read of the creations moves a page-started one a step further, so progress shows without the live stream. */
  const advanceCreations = () => {
    creations = creations.map((entry) => {
      if (entry.state !== 'running' || entry.creationId === fixture.building.creationId) return entry;
      const next = CREATION_ORDER[Math.min(CREATION_ORDER.indexOf(entry.step) + 1, CREATION_ORDER.length - 1)];
      if (options.failCreation) {
        return {
          ...entry, step: 'boot', state: 'failed', updatedAt: now(),
          problem: { code: 'MACHINE_BOOT_FAILED', message: 'The machine did not answer within 6 minutes.', action: 'Try again, or pick another size or region.', at: now() },
        };
      }
      if (next !== 'done') return { ...entry, step: next, updatedAt: now() };
      join({ ...fixture.linkedMachine, machineId: entry.machineId ?? fixture.linkedMachine.machineId, name: entry.name, kind: entry.provider });
      return { ...entry, step: next, state: 'done', updatedAt: now() };
    });
  };

  /** One team, wherever it is: `/api/ultrateam/[teamId]` and `/api/fleet/machines/[id]/teams/[teamId]` answer alike. */
  const answerTeam = (method: string, teamId: string, part: string | undefined, record: Record<string, unknown>): FleetMockAnswer => {
    const summary = overview.swarms.find(({ swarmId }) => swarmId === teamId);
    const older = options.olderTeams?.find((entry) => entry.teamId === teamId);
    if (part === 'events') return { status: 200, body: { events: TEAM_EVENTS, cursor: 'end', more: false } };
    if (method === 'PATCH' && summary) {
      const status = record.action === 'pause' ? 'paused' : record.action === 'stop' ? 'stopped' : 'running';
      overview = { ...overview, swarms: overview.swarms.map((entry) => (entry === summary ? { ...entry, status } : entry)) };
    }
    const changed = overview.swarms.find(({ swarmId }) => swarmId === teamId);
    const team = changed ? teamViewOf(changed) : older;
    return team ? { status: 200, body: { team } } : { status: 404, body: { error: 'This team is gone.' } };
  };

  const answer = (method: string, url: string, body: unknown, ownerHeader = false): FleetMockAnswer | null => {
    const { pathname: path, search } = new URL(url, 'http://flujo.test');
    calls.push({ method, path, search, body, ownerHeader });
    const parts = path.split('/').filter(Boolean);
    const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

    if (path === '/api/needs-you' && method === 'GET') return { status: 200, body: { version: 1, matters: [] } };
    if (path === '/api/model' && method === 'GET') return { status: 200, body: LOCAL_MODELS };
    if (path === '/v1/personas' && method === 'GET') return { status: 200, body: [{ id: 'p-travel', name: 'Travel planner' }] };
    if (path === '/api/flow' && method === 'GET') return { status: 200, body: LOCAL_FLOWS };
    if (path === '/api/mcp/servers' && method === 'GET') return { status: 200, body: LOCAL_SERVERS };
    if (path === '/api/ultrateam/models' && method === 'GET') {
      return { status: 200, body: {
        models: [{ id: 'mdl-opus', name: 'Claude Opus', efforts: ['low', 'medium', 'high'] }, { id: 'mdl-qwen', name: 'Qwen 3.5 Coder', efforts: [] }],
        ...(options.tooOldForFolders ? {} : { folders: [{ path: '/home/me/docs', name: 'docs' }] }),
      } };
    }
    if (path === '/api/ultrateam' && method === 'GET') return { status: 200, body: { teams: options.olderTeams ?? [] } };
    if (parts[0] === 'api' && parts[1] === 'ultrateam' && parts[2]) return answerTeam(method, parts[2], parts[3], record);
    if (path === '/api/a2a/peers' && method === 'GET') return { status: 200, body: { peers } };
    if (path === '/api/a2a/peers' && method === 'POST') {
      const peer = { ...fixture.outsideAgents[0], id: 'peer-new', name: String(record.name ?? 'New agent'), url: String(record.url), endpointUrl: String(record.url) };
      peers = [...peers, peer];
      return { status: 201, body: { peer } };
    }
    if (parts[1] === 'a2a' && parts[3]) {
      const peer = peers.find(({ id }) => id === parts[3]);
      if (!peer) return { status: 404, body: { error: 'This agent is gone.' } };
      if (method === 'DELETE') peers = peers.filter((entry) => entry !== peer);
      return { status: 200, body: method === 'DELETE' ? { trashId: `trash-${peer.id}`, modelsLeft: [] } : { peer } };
    }
    if (parts[1] === 'trash' && parts[3] === 'restore') {
      peers = fixture.outsideAgents;
      return { status: 200, body: { restored: true } };
    }
    if (path === '/api/factory-observatory/fleets' && method === 'POST') {
      return { status: 202, body: { fleet: record.fleet, request: { id: 'req-1', status: 'waiting', text: 'Filed; the operator takes requests about once a minute.' } } };
    }
    if (parts[0] !== 'api' || parts[1] !== 'fleet') return null;
    if (path === '/api/fleet/copyable-settings' && method === 'GET') return { status: 200, body: { settings: ['theme', 'speech_settings'] } };

    if (path === '/api/fleet' && method === 'GET') {
      overviewReads += 1;
      if (options.failOverview) return fleetFailure(503, options.failOverview);
      if (options.failRefresh && overviewReads > 1) {
        return fleetFailure(502, { code: 'PEER_UNREACHABLE', message: 'FLUJO couldn’t reach Home server.', detail: 'connect ETIMEDOUT 192.168.1.20:4200', action: 'Check that Home server is on.', at: now() });
      }
      return { status: 200, body: overview };
    }
    if (path === '/api/fleet/introductions') {
      if (method === 'PATCH') introductions = record.enabled === true;
      return { status: 200, body: { enabled: introductions } };
    }
    if (path === '/api/fleet/changes' && method === 'GET') return { status: 200, body: { changes: changes.map(({ values: _values, canUndo: _canUndo, ...view }) => view) } };
    if (parts[2] === 'changes' && parts[3]) {
      const change = changes.find(({ id }) => id === parts[3]);
      if (!change) return { status: 404, body: { error: 'This change is gone.' } };
      if (method === 'POST') changes = changes.filter((entry) => entry !== change);
      return { status: 200, body: method === 'POST' ? { ok: true } : change };
    }
    if (path === '/api/fleet/invites' && method === 'POST') return { status: 201, body: inviteNow() };
    if (path === '/api/fleet/reach' && method === 'GET') return { status: 200, body: reach };
    if (path === '/api/fleet/reach' && method === 'PATCH') {
      if (record.network === true) reach = networkOn(reach);
      return { status: 200, body: reach };
    }
    if (path === '/api/fleet/directory' && method === 'GET') return { status: 200, body: { machines: fixture.directory } };
    if (path === '/api/fleet/this' && method === 'PATCH') {
      const name = typeof record.name === 'string' ? record.name : overview.thisMachine.name;
      overview = { ...overview, thisMachine: { ...overview.thisMachine, name } };
      return { status: 200, body: { card: { ...fixture.linkAnswer.link.card, machineId: overview.thisMachine.machineId, name }, signature: 'sig', fingerprint: overview.thisMachine.fingerprint } };
    }
    if (path === '/api/fleet/links/preview' && method === 'POST') {
      if (previewFailures > 0) {
        previewFailures -= 1;
        return fleetFailure(502, { code: 'PEER_UNREACHABLE', message: 'The other machine cannot be reached at the address in the invite.', detail: 'connect ECONNREFUSED', at: now() });
      }
      return options.noPreview ? { status: 404, body: '<!DOCTYPE html><title>404</title>' } : { status: 200, body: fixture.linkPreview };
    }
    if (path === '/api/fleet/links' && method === 'POST') {
      const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined;
      join({ ...fixture.linkedMachine, ...(name ? { name } : {}) });
      return { status: 201, body: { ...fixture.linkAnswer, link: { ...fixture.linkAnswer.link, ...(name ? { localName: name } : {}) } } };
    }
    if (parts[2] === 'links' && parts[3]) {
      const target = machine(parts[3]);
      if (!target) return fleetFailure(404, { code: 'NOT_LINKED', message: 'That machine isn’t linked.', at: now() });
      if (method === 'DELETE') {
        overview = { ...overview, machines: overview.machines.filter((entry) => entry.machineId !== parts[3]) };
        return { status: 200, body: { peerTold: target.state === 'online' } };
      }
      if (method === 'PATCH') {
        const name = typeof record.name === 'string' ? record.name : target.name;
        const scopesGranted = Array.isArray(record.scopesGranted) ? record.scopesGranted as FleetScope[] : target.scopesGranted;
        overview = { ...overview, machines: overview.machines.map((entry) => (entry.machineId === target.machineId ? { ...entry, name, scopesGranted } : entry)) };
        return { status: 200, body: { link: { ...fixture.linkAnswer.link, machineId: target.machineId, localName: name } } };
      }
    }
    if (path === '/api/fleet/machines/actions' && method === 'POST') {
      const results = (record.machineIds as string[]).map((machineId) => {
        const { problem } = machine(machineId)!;
        return record.action === 'wake' && problem ? { machineId, problem } : { machineId };
      });
      const done = new Set(results.filter(({ problem }) => !problem).map(({ machineId }) => machineId));
      const changed = (entry: FleetMachineView): FleetMachineView[] => {
        if (!done.has(entry.machineId)) return [entry];
        return record.action === 'disconnect' ? [] : [{ ...entry, told: { action: record.action as 'update' | 'wake' | 'sleep' } }];
      };
      overview = { ...overview, machines: overview.machines.flatMap(changed) };
      return { status: 200, body: { results } };
    }
    if (path === '/api/fleet/machines' && method === 'GET') {
      if (options.failMachinesInfo) return fleetFailure(500, { code: 'INTERNAL', message: 'The list of cloud machines could not be read.', at: now() });
      const sizes = options.runpodCpuOnly
        ? { ...fixture.machinesInfo.sizes, runpod: fixture.machinesInfo.sizes.runpod.filter((preset) => !preset.size.gpu) }
        : fixture.machinesInfo.sizes;
      const answered = { status: 200, body: { ...fixture.machinesInfo, sizes, creations } };
      advanceCreations();
      return answered;
    }
    if (path === '/api/fleet/machines' && method === 'DELETE') {
      const entry = creations.find((value) => value.creationId === record.creationId);
      if (entry?.state === 'running') return fleetFailure(409, { code: 'MACHINE_BUSY', message: `"${entry.name}" is still being made.`, at: now() });
      creations = creations.filter((value) => value.creationId !== record.creationId);
      return { status: 200, body: { ok: true } };
    }
    if (path === '/api/fleet/machines' && method === 'POST') {
      const creationId = `cr-${creations.length + 1}`;
      creations = [...creations, {
        creationId,
        provider: record.provider as FleetProvider,
        accountId: String(record.accountId ?? ''),
        name: String(record.name ?? 'Cloud FLUJO'),
        state: 'running',
        step: 'prepare',
        machineId: fixture.linkedMachine.machineId,
        startedAt: now(),
        updatedAt: now(),
      }];
      return { status: 202, body: { creationId } };
    }
    if (parts[2] === 'machines' && parts[3]) {
      const target = machine(parts[3]);
      if (!target) return machineFailure(404, { code: 'MACHINE_NOT_FOUND', message: 'That machine is gone.', at: now() });
      if (parts[4] === 'open' && method === 'POST') return { status: 200, body: { url: `http://127.0.0.1:1/fleet-open/${target.machineId}`, expiresAt: new Date(Date.now() + 60_000).toISOString() } };
      if (parts[4] === 'in-step') {
        let kept = inStep.get(target.machineId) ?? { kinds: [], withKeys: false, working: false, waiting: 0, away: false, leftAlone: [], failed: [], ...options.inStep };
        if (method === 'PATCH') {
          const { kinds, withKeys, replace = [] } = record as FleetKeepInStepChange;
          const isReplaced = (entry: FleetKeepInStepView['leftAlone'][number]) => replace.some((item) => item.kind === entry.item.kind && item.id === entry.item.id);
          kept = { ...kept, kinds: kinds ?? kept.kinds, withKeys: withKeys ?? kept.withKeys, leftAlone: kept.leftAlone.filter((entry) => !isReplaced(entry)) };
        }
        inStep.set(target.machineId, kept);
        return { status: 200, body: kept };
      }
      if (parts[4] === 'resources' && method === 'GET') return { status: 200, body: fixture.resources };
      if (parts[4] === 'teams' && !parts[5] && method === 'POST') {
        const teamId = `team-${calls.filter((call) => call.method === 'POST' && call.path === path).length}`;
        const members = (Array.isArray(record.members) ? record.members : []) as Array<{ name: string; role: string; model?: string }>;
        overview = {
          ...overview,
          swarms: [...overview.swarms, {
            swarmId: teamId, kind: 'ultrateam', machineId: target.machineId, title: String(record.goal ?? '').slice(0, 120), status: 'running', conversationId: `conv-${teamId}`,
            tasks: { open: 1, working: 0, review: 0, done: 0 },
            members: members.map((member) => ({ name: member.name, role: member.role, state: 'waiting' as const, ...(member.model ? { model: member.model } : {}) })),
          }],
        };
        return { status: 201, body: { machineId: target.machineId, teamId, conversationId: `conv-${teamId}` } };
      }
      if (parts[4] === 'teams' && parts[5]) return answerTeam(method, parts[5], parts[6], record);
      if (parts[4] === 'use' && method === 'POST') {
        const offers = fixture.directory.find((entry) => entry.machineId === target.machineId)?.offers;
        const id = String(record.id ?? '');
        const offered = record.kind === 'tool-server'
          ? offers?.tools.find((tool) => tool.name === id)?.name
          : [...(offers?.models ?? []), ...(offers?.agents ?? [])].find((entry) => entry.id === id || entry.callAs === id || entry.name === id)?.name;
        if (!offered) return fleetFailure(400, { code: 'INVALID_REQUEST', message: `${target.name} does not offer "${id}".`, action: 'Pick one of the things it offers.', at: now() });
        const result: FleetUseResult = {
          kind: record.kind as FleetUseResult['kind'],
          machineId: target.machineId,
          localId: record.kind === 'tool-server' ? `${offered}-on-${target.name}` : `fleet:${target.machineId}:a1b2c3`,
          name: record.kind === 'tool-server' ? `${offered}-on-${target.name}` : `${offered} on ${target.name}`,
          updated: false,
        };
        return { status: 201, body: result };
      }
      if (parts[4] === 'copy' && method === 'POST') {
        const items: FleetCopyRequest['items'] = Array.isArray(record.items) ? record.items : [];
        const results = items.map((item) => {
          if (item.kind === 'login' && /^antigravity/.test(item.id)) return fixture.copyResult.results[2];
          if (item.kind === 'login' && item.id === 'codex') {
            return {
              item, ok: false, name: 'Codex (ChatGPT)',
              problem: { code: 'LOGIN_NOT_COPYABLE', message: 'This machine is already the home of its own Codex login and sends it to other machines.', action: 'Sign in to Codex on one machine only and copy from there.', at: now() },
            };
          }
          if (item.kind === 'mcp-server' && item.id === 'browser') {
            return { item, ok: false, name: 'browser', problem: { code: 'INVALID_REQUEST', message: 'browser needs Chrome, which isn’t installed there.', detail: 'spawn chromium ENOENT', action: 'Install Chrome on that machine, then copy browser again.', at: now() } };
          }
          return { item, ok: true };
        });
        const failed = results.filter((entry) => !entry.ok).length;
        return {
          status: 200,
          body: {
            results,
            ...(failed ? { problem: { code: 'COPY_PARTIAL', message: `${failed} of ${results.length} items could not be copied.`, action: 'Each item below says why and what to do.', at: now() } } : {}),
          },
        };
      }
      if (parts[4] === 'actions' && method === 'POST') {
        if (record.action === 'delete') {
          overview = { ...overview, machines: overview.machines.filter((entry) => entry.machineId !== target.machineId) };
          return { status: 200, body: { machineId: target.machineId, state: 'deleting' } };
        }
        if (record.action === 'wake' && target.problem) return machineFailure(402, target.problem);
        const state = record.action === 'sleep' ? 'sleeping' : 'online';
        return { status: 200, body: { machineId: target.machineId, state } };
      }
    }
    if (path === '/api/fleet/accounts' && method === 'GET') return { status: 200, body: { accounts: overview.accounts } };
    if (path === '/api/fleet/accounts' && method === 'POST') {
      if (record.provider === 'runpod') return machineFailure(401, fixture.runpodRefusal);
      const account = { accountId: `acc-new-${String(record.provider)}`, provider: record.provider, label: String(record.label ?? record.provider), status: 'linked', identity: 'you@example.test', checkedAt: now() };
      overview = { ...overview, accounts: [...overview.accounts, account as FleetOverview['accounts'][number]] };
      return { status: 201, body: { account } };
    }
    if (path === '/api/fleet/accounts/modal-profile') {
      if (method === 'GET') return { status: 200, body: fixture.modalProfile };
      const account = { accountId: 'acc-modal-profile', provider: 'modal', label: 'Modal (studio-lab)', status: 'linked', identity: 'workspace studio-lab', balanceUsd: 23.4, checkedAt: now() };
      overview = { ...overview, accounts: [...overview.accounts, account as FleetOverview['accounts'][number]] };
      return { status: 201, body: { account } };
    }
    if (parts[2] === 'accounts' && parts[3]) {
      const account = overview.accounts.find((entry) => entry.accountId === parts[3]);
      if (!account) return machineFailure(404, { code: 'ACCOUNT_NOT_LINKED', message: 'That account is not connected.', at: now() });
      if (parts[4] === 'check' && method === 'POST') return { status: 200, body: { account } };
      if (method === 'DELETE') {
        overview = { ...overview, accounts: overview.accounts.filter((entry) => entry.accountId !== account.accountId) };
        return { status: 200, body: { ok: true } };
      }
    }
    return { status: 404, body: { error: `No fixture for ${method} ${path}` } };
  };

  return { calls, overview: () => overview, answer, failPreviewOnce: () => { previewFailures += 1; } };
}
