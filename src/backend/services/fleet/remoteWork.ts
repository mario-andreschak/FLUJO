import {
  FLEET_TEAM_CHANGES,
  type FleetAskRequest, type FleetAskResult, type FleetTeamChange, type FleetTeamChangeRequest, type FleetTeamMemberRequest,
  type FleetTeamStartRequest, type FleetTeamStartResult,
} from '@/shared/types/fleet';
import type { UltrateamMachineChoice } from '@/shared/types/ultrateam';
import { normalizeWorkspaceName } from '@/utils/workspace';
import { fleetFetch, fleetJson } from './client';
import { FleetError, problemFrom } from './errors';
import { recordFleetEvent } from './events';
import { getLink } from './links';
import { machineOffers } from './offers';
import { findOffered } from './use';

/**
 * Work on another machine for agents and the Fleet page (#1890): ask one of its agents or models and wait for
 * the answer, start an Ultrateam there and look after it. Every call goes through the signed fleet link.
 */

export const ASK_DEFAULT_SECONDS = 300;
const ASK_MIN_SECONDS = 10;
const ASK_MAX_SECONDS = 3600;
const MAX_MESSAGE_CHARS = 100_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const TEAM_TIMEOUT_MS = 60_000;
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function linked(machineId: string) {
  const link = await getLink(machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { action: 'Link it on the Fleet page first.' });
  return link;
}

export function validateAsk(value: unknown): FleetAskRequest {
  const body = value as Partial<FleetAskRequest> | null;
  if (!body || typeof body.message !== 'string' || !body.message.trim() || body.message.length > MAX_MESSAGE_CHARS) {
    throw FleetError.of('INVALID_REQUEST', `Send a message (up to ${MAX_MESSAGE_CHARS} characters).`);
  }
  for (const key of ['agent', 'model', 'conversationId'] as const) {
    if (body[key] !== undefined && (typeof body[key] !== 'string' || body[key]!.length > 256)) {
      throw FleetError.of('INVALID_REQUEST', `"${key}" must be a short text.`);
    }
  }
  if (body.conversationId !== undefined && !CONVERSATION_ID.test(body.conversationId)) {
    throw FleetError.of('INVALID_REQUEST', 'That is not a conversation id.');
  }
  if (body.timeoutSeconds !== undefined && (typeof body.timeoutSeconds !== 'number' || !Number.isFinite(body.timeoutSeconds))) {
    throw FleetError.of('INVALID_REQUEST', '"timeoutSeconds" must be a number.');
  }
  return {
    message: body.message,
    ...(body.agent ? { agent: body.agent } : {}),
    ...(body.model ? { model: body.model } : {}),
    ...(body.conversationId ? { conversationId: body.conversationId } : {}),
    ...(body.timeoutSeconds !== undefined ? { timeoutSeconds: body.timeoutSeconds } : {}),
  };
}

async function target(machineId: string, request: FleetAskRequest): Promise<string> {
  const direct = request.model ?? request.agent;
  if (direct && /^(?:model|flow)-/.test(direct)) return direct;
  const offers = await machineOffers(machineId);
  if (request.model) {
    const model = findOffered(offers, 'model', request.model);
    if (!model) throw FleetError.of('INVALID_REQUEST', `That machine has no model called "${request.model}".`, { action: 'fleet_machines lists what it offers.' });
    return model.callAs;
  }
  if (request.agent) {
    const agent = findOffered(offers, 'agent', request.agent);
    if (!agent) throw FleetError.of('INVALID_REQUEST', `That machine has no agent called "${request.agent}".`, { action: 'fleet_machines lists what it offers.' });
    return agent.callAs;
  }
  const fallback = offers.agents.find(agent => agent.isDefault) ?? offers.agents[0];
  if (!fallback) throw FleetError.of('INVALID_REQUEST', 'That machine has no agent to ask.', { action: 'Name a model instead.' });
  return fallback.callAs;
}

function answerText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') ? (part as { text: string }).text : '').join('');
  }
  return '';
}

async function readBounded(response: Response): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_ANSWER_BYTES) {
    throw FleetError.of('PEER_REFUSED', 'The answer from the other machine is too long to pass on.', {
      action: 'Ask for a shorter answer, or open the conversation on that machine.',
    });
  }
  return text;
}

function peerWords(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; problem?: { message?: unknown } };
    if (typeof parsed.error === 'string') return parsed.error;
    if (typeof parsed.error?.message === 'string') return parsed.error.message;
    if (typeof parsed.problem?.message === 'string') return parsed.problem.message;
  } catch { /* the other side answered with plain text */ }
  return text.slice(0, 2000);
}

/** `POST /api/fleet/machines/[machineId]/ask`. */
export async function askMachine(machineId: string, request: FleetAskRequest): Promise<FleetAskResult> {
  const link = await linked(machineId);
  const seconds = Math.min(ASK_MAX_SECONDS, Math.max(ASK_MIN_SECONDS, Math.round(request.timeoutSeconds ?? ASK_DEFAULT_SECONDS)));
  const asked = await target(machineId, request);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), seconds * 1000);
  let response: Response;
  let text: string;
  try {
    response = await fleetFetch(machineId, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        model: asked,
        messages: [{ role: 'user', content: request.message }],
        stream: false,
        ...(request.conversationId ? { metadata: { conversationId: request.conversationId, appendMessages: 'true' } } : {}),
      }),
      signal: timeout.signal,
      timeoutMs: seconds * 1000,
    });
    text = await readBounded(response);
  } catch (error) {
    if (timeout.signal.aborted) {
      throw FleetError.of('PEER_TIMEOUT', `${link.card.name} did not answer within ${seconds} seconds.`, {
        action: 'Ask again with a longer timeoutSeconds, or check the conversation on that machine.',
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw FleetError.of('PEER_REFUSED', `${link.card.name} could not answer.`, { detail: peerWords(text), action: 'Read the reason, fix it on that machine, then ask again.' });
  }
  let parsed: { choices?: Array<{ message?: { content?: unknown } }>; conversation_id?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw FleetError.of('PEER_REFUSED', `${link.card.name} answered in a form FLUJO does not understand.`, { detail: text.slice(0, 2000) });
  }
  recordFleetEvent({ kind: 'rpc', toMachineId: machineId, text: `Asked ${asked} on ${link.card.name}.` });
  return {
    machineId,
    asked,
    answer: answerText(parsed.choices?.[0]?.message?.content),
    ...(typeof parsed.conversation_id === 'string' ? { conversationId: parsed.conversation_id } : {}),
  };
}

export function validateTeamStart(value: unknown): FleetTeamStartRequest {
  const body = value as Partial<FleetTeamStartRequest> | null;
  if (!body || typeof body.goal !== 'string' || !body.goal.trim() || body.goal.length > 20_000) {
    throw FleetError.of('INVALID_REQUEST', 'Say what the team should achieve (goal).');
  }
  if (!Array.isArray(body.members) || body.members.length === 0 || body.members.length > 16) {
    throw FleetError.of('INVALID_REQUEST', 'A team needs between 1 and 16 members.');
  }
  for (const member of body.members) {
    if (!member || typeof member.name !== 'string' || !member.name.trim() || typeof member.role !== 'string' || !member.role.trim()) {
      throw FleetError.of('INVALID_REQUEST', 'Each member needs a name and a role.');
    }
  }
  if (body.checklist !== undefined && (!Array.isArray(body.checklist) || body.checklist.some(entry => typeof entry !== 'string'))) {
    throw FleetError.of('INVALID_REQUEST', 'The checklist must be a list of texts.');
  }
  return {
    goal: body.goal,
    members: body.members.map(member => ({
      name: member.name, role: member.role,
      ...(member.model ? { model: member.model } : {}),
      ...(member.effort ? { effort: member.effort } : {}),
      ...(member.machineId ? { machineId: member.machineId } : {}),
      ...(member.instructions ? { instructions: member.instructions } : {}),
    })),
    ...(body.checklist ? { checklist: body.checklist } : {}),
    ...(typeof body.title === 'string' && body.title ? { title: body.title } : {}),
    ...(typeof body.conversationId === 'string' && body.conversationId ? { conversationId: body.conversationId } : {}),
  };
}

/** `POST /api/fleet/machines/[machineId]/teams` → that machine's `POST /api/ultrateam`. */
export async function startTeamOn(machineId: string, request: FleetTeamStartRequest): Promise<FleetTeamStartResult> {
  const link = await linked(machineId);
  const started = await fleetJson<{ teamId?: unknown; conversationId?: unknown }>(machineId, '/api/ultrateam', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    timeoutMs: TEAM_TIMEOUT_MS,
  });
  if (typeof started?.teamId !== 'string') {
    throw FleetError.of('PEER_REFUSED', `${link.card.name} did not start the team.`, {
      action: 'Update FLUJO on that machine to the same version as this one.',
    });
  }
  recordFleetEvent({ kind: 'swarm', toMachineId: machineId, swarmId: started.teamId, text: `Started a team on ${link.card.name}.` });
  return { machineId, teamId: started.teamId, ...(typeof started.conversationId === 'string' ? { conversationId: started.conversationId } : {}) };
}

export function checkTeamId(teamId: string | undefined): string {
  if (!teamId || !TEAM_ID.test(teamId)) throw FleetError.of('INVALID_REQUEST', 'That is not a team id.', { action: 'Use the teamId that starting the team gave back.' });
  return teamId;
}

/** The workspace a team lives in on the other machine, from `?workspace=` (left out: that machine's default). */
export function checkTeamWorkspace(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  try {
    return normalizeWorkspaceName(value);
  } catch {
    throw FleetError.of('INVALID_REQUEST', 'That is not a workspace name.', { detail: value.slice(0, 80) });
  }
}

const CHANGE_TEXT_LIMIT = 20_000;
const SEAT_FIELDS = ['model', 'effort', 'machineId', 'instructions'] as const;
const NEEDS_NAME: readonly FleetTeamChange[] = ['set-member', 'replace-member', 'retire-member'];

function changeText(value: unknown, field: string, nullable: boolean): string | null | undefined {
  if (value === undefined || (nullable && value === null)) return value as null | undefined;
  if (typeof value !== 'string' || value.length > CHANGE_TEXT_LIMIT) {
    throw FleetError.of('INVALID_REQUEST', `"${field}" must be a text${nullable ? ', or null to clear it' : ''}.`);
  }
  return value;
}

/**
 * Checks a change for a team on another machine and keeps only the fields that change takes, so nothing else is
 * passed on. The other machine checks names, models, efforts and machines itself and answers in its own words.
 */
export function validateTeamChange(value: unknown): FleetTeamChangeRequest {
  const body = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const action = body.action;
  if (typeof action !== 'string' || !(FLEET_TEAM_CHANGES as readonly string[]).includes(action)) {
    throw FleetError.of('INVALID_REQUEST', `The action is one of: ${FLEET_TEAM_CHANGES.join(', ')}.`, { detail: String(action).slice(0, 40) });
  }
  const change = action as FleetTeamChange;
  if (change === 'message') {
    const text = changeText(body.text, 'text', false);
    if (!text?.trim()) throw FleetError.of('INVALID_REQUEST', 'Say what to tell the team (text).');
    const taskId = changeText(body.taskId, 'taskId', false);
    return { action: change, text, ...(taskId ? { taskId } : {}) };
  }
  if (change === 'add-task') {
    const [name, text] = [changeText(body.name, 'name', false), changeText(body.text, 'text', false)];
    if (!name?.trim() || !text?.trim()) throw FleetError.of('INVALID_REQUEST', 'Say what to do (text) and which builder does it (name).');
    return { action: change, name, text };
  }
  if (change === 'change-task') {
    const taskId = changeText(body.taskId, 'taskId', false);
    if (!taskId?.trim()) throw FleetError.of('INVALID_REQUEST', 'Say which task to change (taskId).');
    const request: FleetTeamChangeRequest = { action: change, taskId };
    for (const field of ['text', 'acceptance'] as const) {
      const value = body[field];
      if (value !== undefined && typeof value !== 'string') throw FleetError.of('INVALID_REQUEST', `"${field}" must be a text.`);
      if (value !== undefined) request[field] = value;
    }
    const name = changeText(body.name, 'name', true);
    if (name !== undefined) request.name = name;
    if (body.takenBack !== undefined && typeof body.takenBack !== 'boolean') throw FleetError.of('INVALID_REQUEST', '"takenBack" is true or false.');
    if (body.takenBack !== undefined) request.takenBack = body.takenBack;
    return request;
  }
  if (change === 'stop-member') {
    const member = changeText(body.member, 'member', false);
    if (!member?.trim()) throw FleetError.of('INVALID_REQUEST', 'Say which member to stop (member).');
    return { action: change, member };
  }
  if (change === 'add-member') {
    const member = body.member;
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      throw FleetError.of('INVALID_REQUEST', 'Send the new builder as "member": its name, and optionally model, effort, machineId and instructions.');
    }
    const fields = member as Record<string, unknown>;
    const added: Partial<FleetTeamMemberRequest> = {};
    for (const field of ['name', 'role', ...SEAT_FIELDS] as const) {
      const text = changeText(fields[field], `member.${field}`, false);
      if (text) added[field] = text;
    }
    if (!added.name?.trim()) throw FleetError.of('INVALID_REQUEST', 'The new builder needs a name (member.name).');
    return { action: change, member: added };
  }
  if (NEEDS_NAME.includes(change)) {
    const name = changeText(body.name, 'name', false);
    if (!name?.trim()) throw FleetError.of('INVALID_REQUEST', 'Say which member to change (name).');
    const request: FleetTeamChangeRequest = { action: change, name };
    if (change === 'retire-member') return request;
    for (const field of SEAT_FIELDS) {
      if (field === 'instructions' && change === 'replace-member') continue;
      const text = changeText(body[field], field, true);
      if (text !== undefined) request[field] = text;
    }
    return request;
  }
  return { action: change };
}

function teamPath(teamId: string, workspace: string | undefined, suffix = '', query?: URLSearchParams): string {
  const search = new URLSearchParams(query);
  if (workspace) search.set('workspace', workspace);
  const text = search.toString();
  return `/api/ultrateam/${checkTeamId(teamId)}${suffix}${text ? `?${text}` : ''}`;
}

/** What another machine answers for one of its teams: the team, and where a member can be placed as it names them. */
export interface TeamOnMachine {
  team: unknown;
  machines?: UltrateamMachineChoice[];
  machinesProblem?: string;
}

/** What it answers to a change: the team as it is then and, for `change-task`, the id of the changed or newly made task. */
export interface TeamChangedOnMachine {
  team: unknown;
  task?: string;
}

/** A team on another machine as its card shows it (that machine's `GET /api/ultrateam/[teamId]`). */
export async function readTeamOn(machineId: string, teamId: string, workspace?: string, changesOf?: string): Promise<TeamOnMachine> {
  await linked(machineId);
  const query = changesOf ? new URLSearchParams({ changesOf }) : undefined;
  return fleetJson<TeamOnMachine>(machineId, teamPath(teamId, workspace, '', query), { timeoutMs: TEAM_TIMEOUT_MS });
}

/** This FLUJO knows every change it passes on; one the other machine does not know means an older FLUJO there. */
function unknownChangeThere(error: unknown, name: string): unknown {
  const problem = problemFrom(error);
  return problem.code === 'PEER_REFUSED' && problem.detail?.startsWith('400: Send JSON with "action"')
    ? FleetError.of('VERSION_MISMATCH', `${name} runs an older FLUJO that cannot make this change to a team yet.`, { action: `Update FLUJO on ${name}.` })
    : error;
}

/** A change to a team on another machine (that machine's `PATCH /api/ultrateam/[teamId]`), answered with the team. */
export async function changeTeamOn(machineId: string, teamId: string, change: FleetTeamChangeRequest, workspace?: string): Promise<TeamChangedOnMachine> {
  const link = await linked(machineId);
  const checked = validateTeamChange(change);
  const answer = await fleetJson<TeamChangedOnMachine>(machineId, teamPath(teamId, workspace), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(checked),
    timeoutMs: TEAM_TIMEOUT_MS,
  }).catch((error: unknown) => { throw unknownChangeThere(error, link.card.name); });
  recordFleetEvent({ kind: 'swarm', toMachineId: machineId, swarmId: teamId, text: `Team ${teamId} on ${link.card.name}: ${checked.action}.` });
  return answer;
}

/** A page of a team's board events on another machine (that machine's `GET /api/ultrateam/[teamId]/events`). */
export async function teamEventsOn(machineId: string, teamId: string, page: { after?: string | null; limit?: string | null }, workspace?: string): Promise<unknown> {
  await linked(machineId);
  const query = new URLSearchParams();
  if (page.after) query.set('after', page.after.slice(0, 200));
  if (page.limit) query.set('limit', page.limit.slice(0, 8));
  return fleetJson<unknown>(machineId, teamPath(teamId, workspace, '/events', query), { timeoutMs: TEAM_TIMEOUT_MS });
}

/** Status of, or a change to, a team on another machine, for the `fleet_team` tool and the Fleet page. */
export async function teamOn(machineId: string, teamId: string, change: 'status' | FleetTeamChangeRequest, workspace?: string): Promise<TeamOnMachine> {
  return change === 'status' ? readTeamOn(machineId, teamId, workspace) : changeTeamOn(machineId, teamId, change, workspace);
}
