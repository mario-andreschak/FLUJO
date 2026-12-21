import type {
  FleetAskRequest, FleetAskResult, FleetTeamAction, FleetTeamStartRequest, FleetTeamStartResult,
} from '@/shared/types/fleet';
import { fleetFetch, fleetJson } from './client';
import { FleetError } from './errors';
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
  recordFleetEvent({ kind: 'swarm', toMachineId: machineId, text: `Started a team on ${link.card.name}.` });
  return { machineId, teamId: started.teamId, ...(typeof started.conversationId === 'string' ? { conversationId: started.conversationId } : {}) };
}

export function checkTeamId(teamId: string | undefined): string {
  if (!teamId || !TEAM_ID.test(teamId)) throw FleetError.of('INVALID_REQUEST', 'That is not a team id.', { action: 'Use the teamId that starting the team gave back.' });
  return teamId;
}

/** Status of, or a change to, a team on another machine (that machine's `GET`/`PATCH /api/ultrateam/[teamId]`). */
export async function teamOn(machineId: string, teamId: string, action: FleetTeamAction, text?: string): Promise<{ team: unknown }> {
  const link = await linked(machineId);
  checkTeamId(teamId);
  const path = `/api/ultrateam/${teamId}`;
  if (action === 'status') return fleetJson<{ team: unknown }>(machineId, path, { timeoutMs: TEAM_TIMEOUT_MS });
  if (!['message', 'pause', 'resume', 'stop'].includes(action)) {
    throw FleetError.of('INVALID_REQUEST', 'The action must be status, message, pause, resume or stop.');
  }
  if (action === 'message' && (typeof text !== 'string' || !text.trim())) {
    throw FleetError.of('INVALID_REQUEST', 'Say what to tell the team (text).');
  }
  const answer = await fleetJson<{ team: unknown }>(machineId, path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(action === 'message' ? { action, text } : { action }),
    timeoutMs: TEAM_TIMEOUT_MS,
  });
  recordFleetEvent({ kind: 'swarm', toMachineId: machineId, text: `Team ${teamId} on ${link.card.name}: ${action}.` });
  return answer;
}
