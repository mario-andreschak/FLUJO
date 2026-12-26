import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { loadServerConfigs, replaceServerConfigs } from '@/backend/services/mcp/config';
import { getSchedulerService } from '@/backend/services/scheduler';
import { appendRunRecord } from '@/backend/services/scheduler/runHistory';
import { ticketService } from '@/backend/services/ticket';
import { appendMeetingEventBatch, createMeeting, saveMeeting } from '@/backend/services/meetings';
import { createPersonaFromRole, createPublicRole, saveMemoryItems } from '@/backend/services/enduringAgents';
import { appendStatisticsEvent, createStatisticsEvent } from '@/backend/services/statistics';
import { machineIdFor } from '@/backend/services/fleet/identity';
import { mutateLinks } from '@/backend/services/fleet/linkStore';
import { addProject } from '@/backend/services/projects/projectStore';
import { FLEET_PROTOCOL_VERSION, FLEET_SCOPES, type FleetLinkRecord, type FleetMachineKind } from '@/shared/types/fleet';
import {
  MEMORY_KINDS, MEMORY_SCOPES, MEMORY_STATUSES, MEMORY_TRUST_LEVELS, type MemoryItem,
} from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { CreateMeetingParticipantInput, MeetingRecord, MeetingRound, MeetingStatus, RawMeetingEvent } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import type { PlannedExecution, RunCause, RunRecord, TriggerConfig, TriggerType } from '@/shared/types/plannedExecution';
import { freeName } from '@/shared/utils/freeName';
import { compileFlowSpec, type FlowSpec, type FlowSpecNode } from '@/utils/shared/flowSpecCompiler';
import { generatedFlowName } from '@/utils/shared/flowNamePolicy';
import { getCurrentWorkspace } from '@/utils/workspace';
import { saveFinishedWork, type FinishedWork } from './finishedWork';
import { Dice, atMoment } from './repeatable';
import type { Size } from './sizes';
import { HARD_NAME_COUNT, answerOf, nameOf, ownNameOf, sentencesOf } from './words';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Plan {
  size: Size;
  seed: number;
  /** The newest moment of the data. */
  today: number;
  /** Where the stand-ins of stand-ins.mjs listen. */
  standIns: string;
  dataDir: string;
}

function mustWork<T extends { success?: boolean; error?: string }>(what: string, result: T): T {
  if (result.success === false || result.error) throw new Error(`${what}: ${result.error ?? 'not saved'}`);
  return result;
}

const days = (plan: Plan, index: number, count: number) => plan.today - Math.round((index / count) * 364 * DAY) - HOUR;
const folderOf = (plan: Plan, dice: Dice) => (dice.below(3) === 0 ? undefined : `${nameOf(HARD_NAME_COUNT, new Dice(plan.seed, 'folder', dice.below(plan.size.folders)))}`);

/** Runs `make` once for each index, inside its own moment and with its own dice. */
async function eachOf<T>(plan: Plan, kind: string, count: number, make: (index: number, dice: Dice, at: number) => Promise<T>): Promise<T[]> {
  const made: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const dice = new Dice(plan.seed, kind, index);
    const at = days(plan, index, count);
    made.push(await atMoment(at, dice, () => make(index, dice, at)));
  }
  return made;
}

export async function seedProjects(plan: Plan): Promise<string[]> {
  return eachOf(plan, 'project', plan.size.folders, async (index) => {
    const folder = path.join(plan.dataDir, 'projects', `project-${index + 1}${index === 0 ? '-with-a-rather-long-name-that-has-to-be-shortened-somewhere' : ''}`);
    await mkdir(folder, { recursive: true });
    return addProject(folder);
  });
}

const STAND_INS = ['stand-in-fast', 'stand-in-slow', 'stand-in-many-tools', 'stand-in-error', 'stand-in-never'];

export async function seedModels(plan: Plan): Promise<Model[]> {
  return eachOf(plan, 'model', plan.size.models, async (index, dice) => {
    const standIn = STAND_INS[index];
    const model: Model = {
      id: `model-${index + 1}`,
      name: standIn ?? `stand-in-${dice.oneOf([20, 50, 100, 400])}-words-a-second`,
      displayName: standIn ? `Stand-in: ${standIn.replace('stand-in-', '').replaceAll('-', ' ')}` : ownNameOf(index - STAND_INS.length, dice),
      ApiKey: 'stand-in', provider: 'openai', adapter: 'openai', baseUrl: `${plan.standIns}/v1`,
      contextWindow: dice.oneOf([200_000, 400_000, 1_000_000]), supportsTools: index % 7 !== 6,
      ...(index % 4 === 1 ? { description: sentencesOf(3, dice) } : {}),
      ...(index % 5 === 0 ? { favorite: true } : {}),
      ...(folderOf(plan, dice) ? { folder: folderOf(plan, dice) } : {}),
    };
    mustWork(`AI model "${model.displayName}"`, await modelService.addModel(model));
    return model;
  });
}

export async function seedApps(plan: Plan): Promise<string[]> {
  const configs = await loadServerConfigs();
  if (!Array.isArray(configs)) throw new Error(`Connected apps: ${configs.error}`);
  const all = new Map(configs.map(config => [config.name, config]));
  const names = await eachOf(plan, 'app', plan.size.apps, async (index, dice) => {
    const kind = index % 20 === 2 ? 'broken' : index % 20 === 3 ? 'sign-in' : 'works';
    const name = `${kind === 'works' ? dice.oneOf(['mail', 'calendar', 'tasks', 'wiki', 'shop', 'music']) : kind}-${index + 1}`;
    all.set(name, {
      name, transport: 'streamable', serverUrl: `${plan.standIns}/apps/${name}`, disabled: index % 10 === 1, rootPath: '', env: {}, _buildCommand: '', _installCommand: '',
      shownName: nameOf(index, dice).slice(0, 100), source: { type: 'remote' },
      ...(index % 5 === 0 ? { favorite: true } : {}), ...(folderOf(plan, dice) ? { folder: folderOf(plan, dice) } : {}),
    } as MCPServerConfig);
    return name;
  });
  mustWork('Connected apps', await replaceServerConfigs(all));
  return names;
}

/** The kinds of agents people build, from one step to forty. */
function specOf(index: number, dice: Dice, models: Model[], apps: string[], earlier: Flow[]): FlowSpec {
  const step = (key: string, more: Partial<FlowSpecNode> = {}): FlowSpecNode => ({
    key, type: 'process', label: nameOf(HARD_NAME_COUNT, dice), prompt: sentencesOf(dice.between(1, 12), dice), model: dice.oneOf(models).id,
    servers: apps.length ? [{ name: dice.oneOf(apps) }] : [], ...more,
  });
  const inARow = (...steps: FlowSpecNode[]): FlowSpec => {
    const nodes: FlowSpecNode[] = [{ key: 'start', type: 'start' }, ...steps, { key: 'finish', type: 'finish' }];
    return { nodes, edges: nodes.slice(1).map((node, at) => ({ from: nodes[at].key, to: node.key })) };
  };
  switch (index % 6) {
    case 1: return inARow(step('draft'), { key: 'check', type: 'human', label: 'Please check', prompt: sentencesOf(1, dice), title: 'Please check', mode: 'approval' }, step('send'));
    case 2: return inARow(...Array.from({ length: index === 2 ? 40 : dice.between(3, 12) }, (_, at) => step(`step-${at}`)));
    case 3: return earlier.length ? inARow(step('plan'), { key: 'helper', type: 'subflow', label: 'Helper', flow: dice.oneOf(earlier).id } as FlowSpecNode) : inARow(step('plan'));
    case 4: return inARow({ key: 'words', type: 'static', label: 'Fixed words', entries: [{ kind: 'message', role: 'user', content: sentencesOf(2, dice) }] } as FlowSpecNode, step('answer'));
    default: return inARow(step('answer'));
  }
}

export async function seedAgents(plan: Plan, models: Model[], apps: string[]): Promise<Flow[]> {
  const agents: Flow[] = [];
  await eachOf(plan, 'agent', plan.size.agents, async (index, dice) => {
    const name = generatedFlowName(nameOf(index, dice));
    const { flow, issues } = compileFlowSpec({ name, ...specOf(index, dice, models, apps, agents) }, {
      models, servers: apps.map(app => ({ name: app })), flows: agents,
    });
    if (!flow) throw new Error(`Agent "${name}": ${JSON.stringify(issues)}`);
    Object.assign(flow, {
      name, folder: folderOf(plan, dice), favorite: index % 8 === 0, ...(index % 3 === 0 ? { description: sentencesOf(3, dice) } : {}),
    });
    mustWork(`Agent "${name}"`, await flowService.saveFlow(flow));
    agents.push(flow);
  });
  await flowService.saveFlow(Object.assign(flowService.createNewFlow('An agent without a step'), { id: 'agent-without-a-step' }));
  return agents;
}

/** One agent for each stand-in, so that a chat can be started with the AI one wants. */
export async function seedStandInAgents(plan: Plan, models: Model[], app: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const [index, standIn] of STAND_INS.entries()) {
    const dice = new Dice(plan.seed, 'stand-in-agent', index);
    const name = `Talk to ${standIn}`;
    await atMoment(plan.today, dice, async () => {
      const { flow, issues } = compileFlowSpec({
        name,
        nodes: [{ key: 'start', type: 'start' }, {
          key: 'answer', type: 'process', label: 'Answer', prompt: '', model: models[index].id, servers: [{ name: app, tools: [`find_${app.replaceAll('-', '_')}`] }],
        }, { key: 'finish', type: 'finish' }],
        edges: [{ from: 'start', to: 'answer' }, { from: 'answer', to: 'finish' }],
      }, { models, servers: [{ name: app }] });
      if (!flow) throw new Error(`Agent "${name}": ${JSON.stringify(issues)}`);
      mustWork(`Agent "${name}"`, await flowService.saveFlow(Object.assign(flow, { name })));
    });
    names.set(standIn, name);
  }
  return names;
}

/** The first agent did most of the work; every 20th is a task. */
export async function seedPersonas(plan: Plan): Promise<string[]> {
  const roles = await eachOf(plan, 'role', Math.min(6, plan.size.personas), async (index, dice) => createPublicRole({
    name: nameOf(index, dice).slice(0, 100), prompt: sentencesOf(8, dice),
  }));
  return eachOf(plan, 'persona', plan.size.personas, async (index, dice, at) => {
    const personaId = `persona-${index + 1}`;
    await createPersonaFromRole({ id: personaId, name: nameOf(index, dice).slice(0, 100), roleVersionId: roles[index % roles.length].currentVersionId });
    const notes = Array.from({ length: plan.size.notesEach }, (_, note): MemoryItem => {
      const createdAt = at + Math.round((plan.today - at) * (note / plan.size.notesEach));
      const status = MEMORY_STATUSES[note < MEMORY_STATUSES.length ? note : dice.below(10) === 0 ? 0 : 1];
      return {
        schemaVersion: 1, id: `note-${index + 1}-${note + 1}`, personaId, status, kind: MEMORY_KINDS[note % MEMORY_KINDS.length], scope: MEMORY_SCOPES[note % MEMORY_SCOPES.length],
        trust: MEMORY_TRUST_LEVELS[note % MEMORY_TRUST_LEVELS.length], content: `${sentencesOf(dice.between(1, 6), dice)} (${note + 1})`,
        confidence: dice.roll(), importance: dice.roll(), sourceRefs: [{ kind: 'conversation', id: `chat-${note}` }], createdAt, updatedAt: createdAt,
      };
    });
    for (let from = 0; from < notes.length; from += 500) await saveMemoryItems(personaId, notes.slice(from, from + 500));
    const works = index === 0 ? plan.size.finishedWorks : 1;
    await saveFinishedWork(getCurrentWorkspace(), personaId, Array.from({ length: works }, (_, work): FinishedWork => ({
      at: at + Math.round((plan.today - HOUR - at) * (work / works)), asked: sentencesOf(2, dice), answer: answerOf(dice), isTask: work % 20 === 0,
    })));
    return personaId;
  });
}

function triggerOf(index: number, dice: Dice, plan: Plan, apps: string[], agents: Flow[]): { trigger: TriggerConfig; runs: number; every: number } {
  const time = `${dice.below(60)} ${dice.below(24)}`;
  const daily = { trigger: { type: 'schedule', cron: `${time} * * *`, catchUp: dice.below(2) === 0 } as TriggerConfig, runs: 100, every: DAY };
  const weekly = { trigger: { type: 'schedule', cron: `${time} * * ${dice.below(7)}` } as TriggerConfig, runs: 52, every: 7 * DAY };
  const monthly = { trigger: { type: 'schedule', cron: `${time} ${dice.between(1, 28)} * *` } as TriggerConfig, runs: 12, every: 30 * DAY };
  switch (index % 10) {
    case 0: return daily;
    case 1: return { trigger: { type: 'webhook', token: '' }, runs: 40, every: 9 * DAY };
    case 2: return { trigger: { type: 'file-watch', path: path.join(plan.dataDir, 'projects'), events: ['add', 'change'] }, runs: 12, every: 30 * DAY };
    case 3: return { trigger: { type: 'mcp-poll', serverName: dice.oneOf(apps), toolName: 'list', args: {}, cron: `${time} * * *`, evaluate: { mode: 'on-change' } }, runs: 20, every: 18 * DAY };
    case 4: return { trigger: { type: 'url-watch', url: `${plan.standIns}/v1/models`, cron: `${time} * * *` }, runs: 5, every: 60 * DAY };
    case 5: return { trigger: { type: 'flow-event', source: { flowId: dice.oneOf(agents).id }, on: ['completed'] }, runs: 0, every: DAY };
    default: return dice.below(3) === 0 ? monthly : weekly;
  }
}

const RUN_ENDS: Array<Partial<RunRecord> & Pick<RunRecord, 'status'>> = [
  { status: 'completed' }, { status: 'error', error: 'The AI service did not answer.' }, { status: 'skipped', reason: { kind: 'condition-not-met' } }, { status: 'capped', cappedReason: 'maxTurns' },
  { status: 'error', error: 'FLUJO was closed while this ran.', interrupted: true }, { status: 'completed', stalled: true },
];

/** What a run says started it, for each way to start. */
const CAUSES = {
  schedule: { kind: 'schedule' }, webhook: { kind: 'webhook' }, 'file-watch': { kind: 'file', change: 'add' }, 'mcp-poll': { kind: 'mcp-poll' },
  'mcp-event': { kind: 'mcp-event' }, 'url-watch': { kind: 'url-watch' }, 'flow-event': { kind: 'flow-event' },
} as const satisfies Record<TriggerType, RunCause>;

/** Leaves all automations paused, so that none of them starts while the rest is made. */
export async function seedAutomations(plan: Plan, agents: Flow[], apps: string[]): Promise<PlannedExecution[]> {
  const scheduler = getSchedulerService();
  await scheduler.setPaused(true);
  const made = await eachOf(plan, 'automation', plan.size.automations, async (index, dice) => {
    const { trigger, runs, every } = triggerOf(index, dice, plan, apps, agents);
    const agent = dice.oneOf(agents);
    const { execution, error } = await scheduler.create({
      name: nameOf(index, dice), folder: folderOf(plan, dice), enabled: index % 4 !== 3, flowId: agent.id, prompt: sentencesOf(3, dice), trigger, saveConversations: index % 2 === 0,
      ...(index % 9 === 2 ? { startRestriction: 'exclusive' as const } : {}), ...(index % 9 === 5 ? { approvalPolicy: 'pause' as const } : {}),
    });
    if (!execution) throw new Error(`Automation: ${error}`);
    return { execution, runs, every };
  });
  for (const [index, { execution, runs, every }] of made.entries()) {
    const dice = new Dice(plan.seed, 'runs', index);
    await atMoment(plan.today, dice, async () => {
      for (let back = runs; back > 0; back -= 1) {
        const firedAt = plan.today - back * every + dice.below(HOUR);
        const end = runs - back < RUN_ENDS.length ? RUN_ENDS[runs - back] : RUN_ENDS[dice.below(9) === 0 ? 1 : 0];
        await appendRunRecord(execution.id, {
          runId: crypto.randomUUID(), executionGenerationId: execution.generationId, conversationId: crypto.randomUUID(),
          firedAt: new Date(firedAt).toISOString(), finishedAt: new Date(firedAt + dice.between(2, 900) * 1000).toISOString(), triggerSummary: execution.trigger.type,
          cause: CAUSES[execution.trigger.type],
          ...(end.status === 'completed' ? { outputText: answerOf(dice) } : {}), ...end,
        });
      }
    });
  }
  await scheduler.delete(made[made.length - 1].execution.id);
  return made.map(({ execution }) => execution);
}

export async function seedTickets(plan: Plan): Promise<void> {
  const labels = ['bug', 'idea', 'urgent', 'später', '家', 'question'];
  await eachOf(plan, 'ticket', plan.size.tickets, async (index, dice) => {
    const made = mustWork('Ticket', await ticketService.createTicket({
      message: answerOf(dice), ...(index % 6 === 5 ? {} : { title: nameOf(index, dice).slice(0, 120) }), labels: labels.filter(() => dice.below(4) === 0), source: index % 2 ? 'agent' : 'host',
    }));
    if (index % 3 === 1) mustWork('Ticket', await ticketService.updateTicket(made.ticket!.id, { status: 'done' }));
    if (index % 40 === 10) mustWork('Ticket', await ticketService.deleteTicket(made.ticket!.id));
  });
}

const MEETING_ENDS: MeetingStatus[] = ['completed', 'draft', 'paused', 'cancelled', 'error', 'completed'];

export async function seedMeetings(plan: Plan, agents: Flow[], personas: string[]): Promise<MeetingRecord[]> {
  return eachOf(plan, 'meeting', plan.size.meetings, async (index, dice, at) => {
    const participants: Array<CreateMeetingParticipantInput & { name: string }> = [];
    const members = index === 0 ? plan.size.mostInAMeeting : dice.between(2, 6);
    for (let seat = 0; seat < members; seat += 1) participants.push({
      id: `seat-${seat + 1}`, name: freeName(ownNameOf((index + seat) % 20, dice).slice(0, 80), participants),
      ...(seat === 1 && personas.length ? { personaId: dice.oneOf(personas) } : { flowId: dice.oneOf(agents).id }),
    });
    const meeting = await createMeeting({ id: `meeting-${index + 1}`, title: nameOf(index, dice).slice(0, 160), openingPrompt: sentencesOf(4, dice), participants });
    const status = MEETING_ENDS[index % MEETING_ENDS.length];
    if (status === 'draft') return meeting;
    const events: RawMeetingEvent[] = [{ type: 'meeting:started', audience: 'public', openingPrompt: meeting.openingPrompt }];
    const rounds = index === 0 ? Math.ceil(plan.size.longestMeeting / plan.size.mostInAMeeting) : dice.between(1, 5);
    for (let number = 1; number <= rounds; number += 1) {
      const roundId = `round-${number}`;
      const round: MeetingRound = {
        id: roundId, number, phase: 'discussion', status: 'running', snapshotSeq: events.length, eligibleParticipantIds: meeting.participants.map(({ id }) => id), participantTurnIds: {}, startedAt: at,
      };
      events.push({ type: 'round:started', audience: 'public', roundId, round });
      for (const { id, name } of meeting.participants) {
        const seat = { audience: 'public' as const, roundId, participantId: id, participantName: name, turnId: `turn-${number}-${id}` };
        events.push(dice.below(8) === 0 ? { type: 'participant:silent', ...seat } : { type: 'participant:spoke', ...seat, content: answerOf(dice) });
      }
      events.push({ type: 'round:completed', audience: 'public', roundId, roundNumber: number, participantTurnIds: {} });
    }
    events.push(status === 'error' ? { type: 'meeting:error', audience: 'public', error: 'The AI service did not answer.' } : { type: `meeting:${status as 'completed' | 'paused' | 'cancelled'}`, audience: 'public' });
    const { events: saved } = await appendMeetingEventBatch(meeting.id, 'seeded', events);
    return saveMeeting({
      ...meeting, status, roundNumber: rounds, phase: status === 'completed' ? 'completed' : 'discussion', lastEventSeq: saved[saved.length - 1].seq, startedAt: at,
      ...(status === 'paused' ? {} : { completedAt: at + HOUR }), ...(status === 'error' ? { error: 'The AI service did not answer.' } : {}),
    });
  });
}

const MACHINE_KINDS: FleetMachineKind[] = ['desktop', 'server', 'docker', 'modal', 'runpod', 'fly'];

/** Linked machines that are all switched off: this computer cannot play the other end of a sealed link. */
export async function seedMachines(plan: Plan): Promise<void> {
  const links = await eachOf(plan, 'machine', plan.size.machines, async (index, dice, at): Promise<FleetLinkRecord> => {
    const publicKey = dice.bytes(32).toString('base64url');
    const machineId = machineIdFor(publicKey);
    const seen = new Date(plan.today - dice.below(30) * DAY).toISOString();
    return {
      machineId, pairedAt: new Date(at).toISOString(), lastSeenAt: seen, unreachableSince: seen, scopesGranted: index % 3 === 1 ? ['read', 'chat'] : [...FLEET_SCOPES], scopesHeld: [...FLEET_SCOPES],
      card: {
        protocol: FLEET_PROTOCOL_VERSION, machineId, publicKey, name: nameOf(index, dice).slice(0, 64), kind: MACHINE_KINDS[index % MACHINE_KINDS.length], flujoVersion: '3.51.4',
        platform: dice.oneOf(['win32', 'linux', 'darwin']), addresses: ['http://127.0.0.1:9'], issuedAt: new Date(at).toISOString(),
      },
      ...(index % 5 === 2 ? { slowSince: seen } : {}), ...(index % 5 === 3 ? { revokedAt: seen } : {}), ...(index % 5 === 4 ? { localName: nameOf(index + 4, dice).slice(0, 64) } : {}),
    };
  });
  await mutateLinks(before => ({ links: [...before, ...links], result: undefined }));
}

/** A year of runs, model calls and tool calls, oldest day first. */
export async function seedUsage(plan: Plan, agents: Flow[], models: Model[]): Promise<void> {
  const { usageDays, runsADay } = plan.size;
  for (let back = usageDays - 1; back >= 0; back -= 1) {
    const dice = new Dice(plan.seed, 'usage', back);
    const midnight = plan.today - (plan.today % DAY) - back * DAY;
    const latest = Math.min(DAY - 1, plan.today - midnight);
    await atMoment(midnight, dice, async () => {
      for (let run = 0; run < Math.round(runsADay * (0.4 + dice.roll())); run += 1) {
        const runId = crypto.randomUUID();
        const agent = dice.oneOf(agents);
        const model = dice.oneOf(models);
        const timestamp = new Date(midnight + dice.below(latest)).toISOString();
        const outcome = dice.oneOf(['completed', 'completed', 'completed', 'completed', 'error', 'cancelled'] as const);
        const problem = outcome === 'error' ? { errorClass: dice.oneOf(['provider', 'timeout', 'rate_limit', 'network'] as const) } : {};
        const flow = { id: agent.id, name: agent.name };
        const usage = { inputTokens: dice.between(900, 180_000), outputTokens: dice.between(20, 9_000), cachedInputTokens: dice.below(800) };
        const source = dice.oneOf(['chat', 'chat', 'schedule', 'api', 'subflow', 'meeting'] as const);
        const events: Array<Parameters<typeof createStatisticsEvent>[0]> = [
          { type: 'run.started', runId, source, flow, timestamp },
          { type: 'model.attempt', runId, model: { id: model.id, name: model.displayName }, provider: { id: 'openai' }, attempt: 1, outcome, durationMs: dice.between(400, 90_000), usage, timestamp, ...problem },
          { type: 'tool.invocation', runId, tool: { id: 'filesystem/read_file', name: 'read_file', kind: 'mcp' }, outcome: 'completed', durationMs: dice.between(2, 4_000), timestamp },
          { type: 'run.finished', runId, source, flow, outcome, durationMs: dice.between(500, 200_000), usage, timestamp, ...problem },
        ];
        for (const event of events) await appendStatisticsEvent(createStatisticsEvent(event));
      }
    });
  }
}
