import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { flujoBaseUrl, flujoWorkspace } from './client.js';

/**
 * Fleet tools (#1890): an agent on this FLUJO can see the person's other machines, ask their agents and models,
 * start a team there, look after it, and wake or put a machine to sleep. Each tool calls this FLUJO's own
 * `/api/fleet/*` routes, which reach the other machine through the signed fleet link. A failure comes back as
 * readable text: what went wrong, the other side's own words and what to do.
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_power'] as const;
export type FleetToolName = (typeof FLEET_TOOL_NAMES)[number];

export function isFleetTool(name: string): name is FleetToolName {
  return (FLEET_TOOL_NAMES as readonly string[]).includes(name);
}

const MACHINE = {
  type: 'string',
  description: 'The machine, by the name fleet_machines shows (e.g. "Studio PC") or by its id (m_…).',
} as const;

export function fleetToolDefinitions(): Tool[] {
  return [
    {
      name: 'fleet_machines',
      description: 'List the other FLUJO machines linked to this one (desktops, Docker, cloud machines): their name, id, '
        + 'whether they are online, asleep or failing, and what each offers — its agents and models (use the name with '
        + 'fleet_ask) and its tool servers. Call this first to find a machine for fleet_ask or fleet_start_team.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    {
      name: 'fleet_ask',
      description: 'Ask an agent or a model on another linked machine and wait for its answer. Name an agent OR a model '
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
          timeoutSeconds: { type: 'number', description: 'How long to wait for the answer, 10 to 3600 seconds. Default 300.' },
        },
        required: ['machine', 'message'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'fleet_start_team',
      description: 'Start a team of agents (an Ultrateam) on another linked machine to work on a goal together. Each '
        + 'member gets a name and a role, optionally a model and an effort. Returns the teamId; follow it with fleet_team.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          goal: { type: 'string', description: 'What the team should achieve, with everything it needs to know.' },
          members: {
            type: 'array',
            minItems: 1,
            maxItems: 16,
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Short member name, e.g. "Ada".' },
                role: { type: 'string', description: 'What this member does, e.g. "writes the tests".' },
                model: { type: 'string', description: 'Model for this member on that machine (optional).' },
                effort: { type: 'string', description: 'How hard the model thinks: low, medium, high or max (optional).' },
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
        + 'messages; "message" tells the team lead something (needs text); "pause", "resume" and "stop" control it.',
      inputSchema: {
        type: 'object',
        properties: {
          machine: MACHINE,
          teamId: { type: 'string', description: 'The teamId fleet_start_team gave back.' },
          action: { type: 'string', enum: ['status', 'message', 'pause', 'resume', 'stop'] },
          text: { type: 'string', description: 'The message for action "message".' },
        },
        required: ['machine', 'teamId', 'action'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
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

export async function fleetRequest<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${flujoBaseUrl()}${path}`, {
      method: init.method ?? 'GET',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'x-flujo-workspace': flujoWorkspace(),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    } as RequestInit);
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
    if (controller.signal.aborted) throw new FleetToolError(`No answer within ${Math.round(timeoutMs / 1000)} seconds.`);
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
  throw new FleetToolError(`There is no linked machine called "${key}". Linked machines: ${names}.`);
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

async function run(name: FleetToolName, args: Record<string, unknown>): Promise<CallToolResult> {
  switch (name) {
    case 'fleet_machines': {
      const machines = await directory();
      if (machines.length === 0) return text('No other machines are linked yet. Link one on the Fleet page of FLUJO.');
      return text({ machines: machines.map(summary) });
    }
    case 'fleet_ask': {
      const machine = await resolveMachine(args.machine);
      const message = optionalText(args.message, 'message');
      if (!message?.trim()) throw new FleetToolError('Say what to ask (message).');
      const timeoutSeconds = typeof args.timeoutSeconds === 'number' && Number.isFinite(args.timeoutSeconds) ? args.timeoutSeconds : 300;
      const answer = await fleetRequest<{ answer: string; conversationId?: string; asked: string }>(
        `/api/fleet/machines/${machine.machineId}/ask`,
        {
          method: 'POST',
          body: {
            message,
            ...(optionalText(args.agent, 'agent') ? { agent: args.agent } : {}),
            ...(optionalText(args.model, 'model') ? { model: args.model } : {}),
            ...(optionalText(args.conversationId, 'conversationId') ? { conversationId: args.conversationId } : {}),
            timeoutSeconds,
          },
          timeoutMs: (Math.min(3600, Math.max(10, timeoutSeconds)) + 60) * 1000,
        },
      );
      return text({ machine: machine.name, asked: answer.asked, answer: answer.answer, conversationId: answer.conversationId });
    }
    case 'fleet_start_team': {
      const machine = await resolveMachine(args.machine);
      const started = await fleetRequest<{ teamId: string; conversationId?: string }>(`/api/fleet/machines/${machine.machineId}/teams`, {
        method: 'POST',
        body: { goal: args.goal, members: args.members, ...(args.checklist === undefined ? {} : { checklist: args.checklist }) },
        timeoutMs: 90_000,
      });
      return text({ machine: machine.name, teamId: started.teamId, conversationId: started.conversationId,
        next: 'Use fleet_team with this teamId and action "status" to follow it.' });
    }
    case 'fleet_team': {
      const machine = await resolveMachine(args.machine);
      const teamId = optionalText(args.teamId, 'teamId');
      if (!teamId) throw new FleetToolError('Say which team (teamId from fleet_start_team).');
      const action = args.action;
      if (action !== 'status' && action !== 'message' && action !== 'pause' && action !== 'resume' && action !== 'stop') {
        throw new FleetToolError('The action must be status, message, pause, resume or stop.');
      }
      const path = `/api/fleet/machines/${machine.machineId}/teams/${encodeURIComponent(teamId)}`;
      const answer = action === 'status'
        ? await fleetRequest<{ team: unknown }>(path, { timeoutMs: 90_000 })
        : await fleetRequest<{ team: unknown }>(path, { method: 'PATCH', body: { action, ...(action === 'message' ? { text: args.text } : {}) }, timeoutMs: 90_000 });
      return text({ machine: machine.name, team: answer.team });
    }
    case 'fleet_power': {
      const machine = await resolveMachine(args.machine);
      if (args.action !== 'wake' && args.action !== 'sleep') throw new FleetToolError('The action must be wake or sleep.');
      const answer = await fleetRequest<unknown>(`/api/fleet/machines/${machine.machineId}/actions`, {
        method: 'POST', body: { action: args.action }, timeoutMs: 600_000,
      });
      return text({ machine: machine.name, action: args.action, result: answer });
    }
  }
}

/** Runs a fleet tool. Never throws: every failure becomes a readable error result for the agent. */
export async function callFleetTool(name: FleetToolName, args: Record<string, unknown>): Promise<CallToolResult> {
  try {
    return await run(name, args);
  } catch (error) {
    return text(error instanceof Error ? error.message : String(error), true);
  }
}
