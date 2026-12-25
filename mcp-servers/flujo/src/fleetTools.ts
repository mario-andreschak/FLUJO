import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { askingRun, fleetCallerHeaders, flujoBaseUrl, flujoWorkspace } from './client.js';

/**
 * Fleet tools (#1890): an agent on this FLUJO can see the person's other machines, ask their agents and models,
 * start a team there, look after it, copy or delete things there, and wake or put a machine to sleep. Each tool calls
 * this FLUJO's own `/api/fleet/*` routes, which reach the other machine through the signed fleet link. A failure comes back as
 * readable text: what went wrong, the other side's own words and what to do.
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_copy', 'fleet_remove', 'fleet_power'] as const;
export type FleetToolName = (typeof FLEET_TOOL_NAMES)[number];

export function isFleetTool(name: string): name is FleetToolName {
  return (FLEET_TOOL_NAMES as readonly string[]).includes(name);
}

const TEAM_ROLES = ['lead', 'builder', 'reviewer'] as const;
const TEAM_ACTIONS = [
  'status', 'message', 'add-task', 'change-task', 'pause', 'resume', 'stop', 'add-member', 'set-member', 'replace-member', 'retire-member', 'stop-member',
] as const;
type TeamAction = (typeof TEAM_ACTIONS)[number];

/** What fleet_copy and fleet_remove call things, and FLUJO's own word for each. */
const REMOVE_KINDS = { agent: 'flow', model: 'model', app: 'mcp-server' } as const;
const COPY_KINDS = { ...REMOVE_KINDS, agent_with_memory: 'persona' } as const;

const MACHINE = {
  type: 'string',
  description: 'The machine, by the name fleet_machines shows (e.g. "Studio PC") or by its id (m_…).',
} as const;

export function fleetToolDefinitions(): Tool[] {
  return [
    {
      name: 'fleet_machines',
      description: 'List the other FLUJO machines connected to this one (desktops, Docker, cloud machines): their name, id, '
        + 'whether they are online, asleep or failing, and what each offers — its agents and models (use the name with '
        + 'fleet_ask) and its tool servers. Call this first to find a machine for fleet_ask or fleet_start_team.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    {
      name: 'fleet_ask',
      description: 'Ask an agent or a model on another connected machine and wait for its answer. Name an agent OR a model '
        + 'from fleet_machines; with neither, that machine\'s default agent answers. The result has the answer and a '
        + 'conversationId: pass it again to continue the same conversation there. Use it to hand work to a machine '
        + 'that has the right files, programs, models or more power. Wakes a sleeping cloud machine first.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          agent: { type: 'string', description: 'Name of an agent on that machine.' },
          model: { type: 'string', description: 'Name of a model on that machine (used when no agent is named).' },
          message: { type: 'string', description: 'What to ask or ask for. Include everything the other side needs: it cannot see this conversation.' },
          conversationId: { type: 'string', description: 'Continue this conversation on that machine (from an earlier fleet_ask).' },
          timeoutSeconds: { type: 'number', description: 'Stop waiting after this many seconds. Leave it out to wait as long as the other machine works.' },
        },
        required: ['machine', 'message'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'fleet_start_team',
      description: 'Start a team of agents (an Ultrateam) on another connected machine to work on a goal together. A team '
        + 'has exactly one lead (splits the job and puts the pieces together), exactly one reviewer (checks the work) '
        + 'and at least one builder (does the work). Each member gets a short name and one of those roles, '
        + 'optionally a model, an effort and its own instructions. Returns the teamId; follow it with fleet_team.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          goal: { type: 'string', description: 'What the team should achieve, with everything it needs to know.' },
          members: {
            type: 'array',
            minItems: 3,
            maxItems: 16,
            description: 'Exactly one lead, exactly one reviewer and one or more builders.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Short member name, e.g. "ada".' },
                role: { type: 'string', enum: [...TEAM_ROLES], description: 'lead, builder or reviewer.' },
                model: { type: 'string', description: 'Model for this member on that machine (optional).' },
                effort: { type: 'string', description: 'How hard the model thinks: low, medium, high or max (optional).' },
                instructions: { type: 'string', description: 'What this member in particular should do or keep in mind (optional).' },
              },
              required: ['name', 'role'],
              additionalProperties: false,
            },
          },
          checklist: { type: 'array', items: { type: 'string' }, description: 'Steps that must be done before the team is finished (optional).' },
        },
        required: ['machine', 'goal', 'members'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'fleet_team',
      description: 'Look after a team started with fleet_start_team: "status" shows its members, board and recent '
        + 'messages; "message" tells the team lead something (needs text), also about one task (taskId); "add-task" gives a builder (name) a further part of the job '
        + '(text); "change-task" changes a task that is already given out (taskId): what should be done (text), what counts as done (acceptance), who has it (name) '
        + 'or whether it is taken back (takenBack), and whoever works on it goes on with what is there now; "pause", "resume" and "stop" control it. '
        + 'Members: "add-member" adds a builder (name, optionally model, effort, memberMachineId, instructions); '
        + '"set-member" gives a member another model, effort, machine or instructions from its next turn; '
        + '"replace-member" gives its seat a fresh agent that goes on with its work (use it for a member that failed); '
        + '"retire-member" lets a builder with no open work leave; "stop-member" stops one member.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          teamId: { type: 'string', description: 'The teamId fleet_start_team gave back.' },
          action: { type: 'string', enum: [...TEAM_ACTIONS] },
          text: { type: 'string', description: 'The message for action "message"; what should be done for "add-task" and "change-task" (in full).' },
          taskId: { type: 'string', description: 'change-task: the task. message: the task of the board it is about (optional).' },
          acceptance: { type: 'string', description: 'change-task: what counts as done, in full.' },
          takenBack: { type: 'boolean', description: 'change-task: true when it is no longer to be done, false to bring it back.' },
          name: { type: 'string', description: 'The member to add, change, replace, retire or stop, or who gets the task (change-task: "" for nobody).' },
          model: { type: 'string', description: 'add-member, set-member, replace-member: the member\'s model ("" for the default).' },
          effort: { type: 'string', description: 'add-member, set-member, replace-member: low, medium, high or max ("" for the model\'s own).' },
          memberMachineId: { type: 'string', description: 'add-member, set-member, replace-member: the id (m_…) of a machine connected to the team\'s machine to run this member on ("" for the team\'s own machine).' },
          instructions: { type: 'string', description: 'add-member, set-member: what this member in particular should do ("" clears it).' },
        },
        required: ['machine', 'teamId', 'action'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'fleet_copy',
      description: 'Copy agents, AI models or apps (MCP servers) from this FLUJO to another connected machine. What '
        + 'an agent needs (its models, apps and the agents it calls) goes along, and an agent with memory (a persona) also '
        + 'takes along what it remembers. Something that is there already is updated, so change it here and copy again to '
        + 'change it there. The person can take these changes back on that machine, but not a sign-in to ChatGPT Codex that '
        + 'replaced the one there. Without with_keys no key or sign-in travels and the answer lists what was left out. '
        + 'With with_keys the person is asked in this chat first and sees every key that would go. To make something new '
        + 'only on that machine, ask one of its agents with fleet_ask.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          items: {
            type: 'array',
            minItems: 1,
            description: 'What to copy.',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: Object.keys(COPY_KINDS) },
                name: { type: 'string', description: 'Its name or id on this FLUJO.' },
              },
              required: ['kind', 'name'],
              additionalProperties: false,
            },
          },
          with_memories: { type: 'boolean', description: 'Whether an agent with memory takes along what it remembers. Default true.' },
          with_keys: { type: 'boolean', description: 'Send the API keys and sign-ins too. The person must say yes. Default false.' },
        },
        required: ['machine', 'items'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true, destructiveHint: true, idempotentHint: true },
    },
    {
      name: 'fleet_remove',
      description: 'Delete an agent, an AI model or an app (MCP server) on another connected machine, also while it is in use. '
        + 'The answer names what uses it there, so you can give it something else. The person can take the deletion back '
        + 'on that machine, and then everything that used it works as before. Use it only when the person wants the thing gone.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          kind: { type: 'string', enum: Object.keys(REMOVE_KINDS) },
          name: { type: 'string', description: 'Its name or id on that machine.' },
        },
        required: ['machine', 'kind', 'name'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true, destructiveHint: true },
    },
    {
      name: 'fleet_power',
      description: 'Wake a sleeping cloud or Docker machine before giving it work, or put it to sleep when the work is '
        + 'done so it stops costing money. Desktop machines cannot be woken from here.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          action: { type: 'string', enum: ['wake', 'sleep'] },
        },
        required: ['machine', 'action'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true, destructiveHint: false },
    },
  ];
}

interface Problem { message?: string; detail?: string; action?: string; code?: string }

export class FleetToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FleetToolError';
  }
}

function describeProblem(problem: Problem | undefined, fallback: string): string {
  const parts = [problem?.message || fallback];
  if (problem?.detail) parts.push(`(${problem.detail})`);
  if (problem?.action) parts.push(`What to do: ${problem.action}`);
  return parts.join(' ');
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * How long fleet_power waits for a wake or sleep: FLUJO's own limit for a machine action (the slowest provider start,
 * 8 minutes, plus 10) and a minute more, so a slow wake is reported by FLUJO, never cut off here.
 */
export const POWER_WAIT_MS = 19 * 60_000;

export interface FleetAnswer { ok: boolean; status: number; text(): Promise<string> }
export type FleetFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<FleetAnswer>;

/**
 * One request to this FLUJO that waits for its answer as long as `signal` allows. Node's fetch stops waiting for an
 * answer after 5 minutes, and a wake or a long ask answers only when it is done.
 */
export const patientFetch: FleetFetch = (url, init) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const body = init.body === undefined ? undefined : Buffer.from(init.body, 'utf8');
  const request = send(target, {
    method: init.method,
    headers: { ...init.headers, ...(body ? { 'content-length': String(body.length) } : {}) },
    signal: init.signal,
  }, (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('error', reject);
    response.on('end', () => {
      const status = response.statusCode ?? 0;
      const text = Buffer.concat(chunks).toString('utf8');
      resolve({ ok: status >= 200 && status < 300, status, text: async () => text });
    });
  });
  request.on('error', reject);
  request.end(body);
});

let fleetFetch: FleetFetch = patientFetch;

/** Tests answer the fleet tools' requests themselves; `undefined` puts the real requests back. */
export function setFleetFetchForTests(fetcher: FleetFetch | undefined): void {
  fleetFetch = fetcher ?? patientFetch;
}

/** `timeoutMs: null` waits as long as the work takes; `signal` ends the wait when the call is stopped. */
export async function fleetRequest<T>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number | null; signal?: AbortSignal } = {},
): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : init.timeoutMs;
  const timer = timeoutMs === null ? undefined : setTimeout(() => controller.abort(), timeoutMs);
  timer?.unref?.();
  try {
    const response = await fleetFetch(`${flujoBaseUrl()}${path}`, {
      method: init.method ?? 'GET',
      signal: init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal,
      headers: {
        accept: 'application/json',
        'cache-control': 'no-store',
        'x-flujo-workspace': flujoWorkspace(),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...((init.method ?? 'GET') === 'GET' ? {} : { 'x-flujo-owner-action': '1' }),
        ...fleetCallerHeaders(),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await response.text();
    let body: unknown = {};
    if (text) {
      try { body = JSON.parse(text); }
      catch { throw new FleetToolError(`FLUJO answered in a form the fleet tools do not understand (${response.status}).`); }
    }
    if (!response.ok) {
      const record = body as { problem?: Problem; error?: unknown };
      throw new FleetToolError(describeProblem(record.problem, typeof record.error === 'string' ? record.error : `FLUJO refused (${response.status}).`));
    }
    return body as T;
  } catch (error) {
    if (controller.signal.aborted && timeoutMs !== null) throw new FleetToolError(`No answer within ${Math.round(timeoutMs / 1000)} seconds.`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface DirectoryEntry {
  machineId: string;
  name: string;
  kind: string;
  state: string;
  lastSeenAt?: string;
  offers?: {
    models: Array<{ name: string; callAs: string }>;
    agents: Array<{ name: string; callAs: string; isDefault?: boolean }>;
    tools: Array<{ name: string; enabled: boolean }>;
  };
  problem?: Problem;
}

async function directory(): Promise<DirectoryEntry[]> {
  const answer = await fleetRequest<{ machines?: DirectoryEntry[] }>('/api/fleet/directory', { timeoutMs: 30_000 });
  return Array.isArray(answer.machines) ? answer.machines : [];
}

/** Finds a machine by id or name (case does not matter). */
export async function resolveMachine(wanted: unknown): Promise<DirectoryEntry> {
  if (typeof wanted !== 'string' || !wanted.trim()) throw new FleetToolError('Say which machine (its name or id from fleet_machines).');
  const machines = await directory();
  const key = wanted.trim();
  const byId = machines.find(machine => machine.machineId === key);
  if (byId) return byId;
  const byName = machines.filter(machine => machine.name.toLowerCase() === key.toLowerCase());
  if (byName.length === 1) return byName[0];
  const names = machines.map(machine => `"${machine.name}" (${machine.machineId})`).join(', ') || 'none';
  if (byName.length > 1) throw new FleetToolError(`Several machines are called "${key}". Use the id instead: ${names}.`);
  throw new FleetToolError(`There is no connected machine called "${key}". Connected machines: ${names}.`);
}

function text(value: unknown, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) };
}

function summary(entry: DirectoryEntry) {
  return {
    machine: entry.name,
    id: entry.machineId,
    kind: entry.kind,
    state: entry.state,
    ...(entry.lastSeenAt ? { lastSeenAt: entry.lastSeenAt } : {}),
    ...(entry.offers ? {
      agents: entry.offers.agents.map(agent => agent.isDefault ? `${agent.name} (default)` : agent.name),
      models: entry.offers.models.map(model => model.name),
      toolServers: entry.offers.tools.filter(tool => tool.enabled).map(tool => tool.name),
    } : {}),
    ...(entry.problem ? { problem: describeProblem(entry.problem, 'Not reachable right now.') } : {}),
  };
}

function optionalText(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new FleetToolError(`"${name}" must be text.`);
  return value;
}

/** The body of a team change, as `PATCH /api/fleet/machines/[machineId]/teams/[teamId]` takes it. */
function teamChange(action: Exclude<TeamAction, 'status'>, args: Record<string, unknown>): Record<string, unknown> {
  if (action === 'message') return { action, text: optionalText(args.text, 'text'), taskId: optionalText(args.taskId, 'taskId') };
  if (action === 'pause' || action === 'resume' || action === 'stop') return { action };
  if (action === 'change-task') {
    const taskId = optionalText(args.taskId, 'taskId');
    if (!taskId) throw new FleetToolError('Say which task (taskId) to change. Action "status" shows the tasks.');
    return {
      action, taskId, text: optionalText(args.text, 'text'), acceptance: optionalText(args.acceptance, 'acceptance'),
      name: args.name === '' ? null : optionalText(args.name, 'name'), takenBack: args.takenBack,
    };
  }
  const name = optionalText(args.name, 'name')?.trim();
  if (!name) throw new FleetToolError(`Say which member (name) for ${action}.`);
  if (action === 'add-task') return { action, name, text: optionalText(args.text, 'text') };
  if (action === 'stop-member') return { action, member: name };
  if (action === 'retire-member') return { action, name };
  const seat: Record<string, string> = {};
  for (const [field, key] of [['model', 'model'], ['effort', 'effort'], ['machineId', 'memberMachineId'], ['instructions', 'instructions']] as const) {
    if (field === 'instructions' && action === 'replace-member') continue;
    if (args[key] === undefined || args[key] === null) continue;
    if (typeof args[key] !== 'string') throw new FleetToolError(`"${key}" must be text.`);
    seat[field] = args[key] as string;
  }
  if (action === 'add-member') {
    const member: Record<string, string> = { name, role: 'builder' };
    for (const [field, value] of Object.entries(seat)) if (value) member[field] = value;
    return { action, member };
  }
  return { action, name, ...seat };
}

function kindOf<T extends string>(kinds: Record<string, T>, value: unknown): T {
  if (typeof value === 'string' && Object.hasOwn(kinds, value)) return kinds[value];
  throw new FleetToolError(`"kind" must be one of: ${Object.keys(kinds).join(', ')}.`);
}

function nameOf(value: unknown): string {
  const name = optionalText(value, 'name');
  if (!name?.trim()) throw new FleetToolError('Say which one ("name").');
  return name;
}

interface CopyAnswer {
  listedThere?: true;
  results: Array<{ item: { kind: string; id: string }; ok: boolean; name?: string; neededBy?: { id: string }; notice?: string; leftOut?: string[]; problem?: Problem }>;
}

function copied({ results }: CopyAnswer) {
  const kinds = Object.fromEntries(Object.entries(COPY_KINDS).map(([word, kind]) => [kind, word]));
  return results.map(({ item, ok, name, neededBy, notice, leftOut, problem }) => ({
    kind: kinds[item.kind] ?? item.kind,
    name: name ?? item.id,
    result: ok ? 'copied' : 'failed',
    ...(problem ? { problem: describeProblem(problem, 'It could not be copied.') } : {}),
    ...(neededBy ? { goesWith: results.find(other => other.item.id === neededBy.id)?.name ?? neededBy.id } : {}),
    ...(leftOut?.length ? { leftOut } : {}),
    ...(notice ? { note: notice } : {}),
  }));
}

async function run(name: FleetToolName, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  switch (name) {
    case 'fleet_machines': {
      const machines = await directory();
      if (machines.length === 0) return text('No other machines are connected yet. Connect one on the page Machines of FLUJO.');
      return text({ machines: machines.map(summary) });
    }
    case 'fleet_ask': {
      const machine = await resolveMachine(args.machine);
      const message = optionalText(args.message, 'message');
      if (!message?.trim()) throw new FleetToolError('Say what to ask (message).');
      const timeoutSeconds = typeof args.timeoutSeconds === 'number' && args.timeoutSeconds > 0 ? args.timeoutSeconds : undefined;
      const answer = await fleetRequest<{ answer: string; conversationId?: string; asked: string }>(
        `/api/fleet/machines/${machine.machineId}/ask`,
        {
          method: 'POST',
          body: {
            message,
            ...(optionalText(args.agent, 'agent') ? { agent: args.agent } : {}),
            ...(optionalText(args.model, 'model') ? { model: args.model } : {}),
            ...(optionalText(args.conversationId, 'conversationId') ? { conversationId: args.conversationId } : {}),
            ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
          },
          timeoutMs: null,
          signal,
        },
      );
      return text({ machine: machine.name, asked: answer.asked, answer: answer.answer, conversationId: answer.conversationId });
    }
    case 'fleet_start_team': {
      const machine = await resolveMachine(args.machine);
      const started = await fleetRequest<{ teamId: string; conversationId?: string }>(`/api/fleet/machines/${machine.machineId}/teams`, {
        method: 'POST',
        body: { goal: args.goal, members: args.members, ...(args.checklist === undefined ? {} : { checklist: args.checklist }) },
        timeoutMs: null,
        signal,
      });
      return text({ machine: machine.name, teamId: started.teamId, conversationId: started.conversationId,
        next: 'Use fleet_team with this teamId and action "status" to follow it.' });
    }
    case 'fleet_team': {
      const machine = await resolveMachine(args.machine);
      const teamId = optionalText(args.teamId, 'teamId');
      if (!teamId) throw new FleetToolError('Say which team (teamId from fleet_start_team).');
      const action = args.action;
      if (typeof action !== 'string' || !(TEAM_ACTIONS as readonly string[]).includes(action)) {
        throw new FleetToolError(`The action must be one of: ${TEAM_ACTIONS.join(', ')}.`);
      }
      const path = `/api/fleet/machines/${machine.machineId}/teams/${encodeURIComponent(teamId)}`;
      const answer = action === 'status'
        ? await fleetRequest<{ team: unknown }>(path, { timeoutMs: 90_000 })
        : await fleetRequest<{ team: unknown }>(path, { method: 'PATCH', body: teamChange(action as Exclude<TeamAction, 'status'>, args), timeoutMs: null, signal });
      return text({ machine: machine.name, team: answer.team });
    }
    case 'fleet_copy': {
      const machine = await resolveMachine(args.machine);
      if (!Array.isArray(args.items) || args.items.length === 0) throw new FleetToolError('Say what to copy (items).');
      const items = (args.items as Array<Record<string, unknown> | null>).map(item => ({ kind: kindOf(COPY_KINDS, item?.kind), id: nameOf(item?.name) }));
      const answer = await fleetRequest<CopyAnswer>(`/api/fleet/machines/${machine.machineId}/copy`, {
        method: 'POST', body: { items, withSecrets: args.with_keys === true, withMemories: args.with_memories !== false, agent: { run: askingRun() } }, timeoutMs: null, signal,
      });
      return text({
        machine: machine.name, items: copied(answer),
        ...(answer.listedThere || !answer.results.some(({ ok }) => ok) ? {} : {
          note: `The FLUJO on ${machine.name} is older and keeps no list of these changes, so they cannot be taken back there. Update it for that.`,
        }),
      }, answer.results.every(result => !result.ok));
    }
    case 'fleet_remove': {
      const machine = await resolveMachine(args.machine);
      const removed = await fleetRequest<{ name: string; usedBy: string[] }>(`/api/fleet/machines/${machine.machineId}/remove`, {
        method: 'POST', body: { kind: kindOf(REMOVE_KINDS, args.kind), name: nameOf(args.name) },
      });
      return text({
        machine: machine.name, deleted: removed.name,
        ...(removed.usedBy.length ? { usedBy: removed.usedBy, note: 'These still name it. Check whether they need something in its place; when the deletion is taken back they work as before.' } : {}),
      });
    }
    case 'fleet_power': {
      const machine = await resolveMachine(args.machine);
      if (args.action !== 'wake' && args.action !== 'sleep') throw new FleetToolError('The action must be wake or sleep.');
      const answer = await fleetRequest<unknown>(`/api/fleet/machines/${machine.machineId}/actions`, {
        method: 'POST', body: { action: args.action }, timeoutMs: POWER_WAIT_MS,
      });
      return text({ machine: machine.name, action: args.action, result: answer });
    }
  }
}

/** Runs a fleet tool until `signal` ends. Never throws: every failure becomes a readable error result for the agent. */
export async function callFleetTool(name: FleetToolName, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  try {
    return await run(name, args, signal);
  } catch (error) {
    return text(error instanceof Error ? error.message : String(error), true);
  }
}
