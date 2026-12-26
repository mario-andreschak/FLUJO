import { createHash } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { WORKSPACE_NAME_PATTERN } from '@/utils/workspace';
import type { ModelReasoningEffort } from '@/shared/types/model/provider';
import type { FleetErrorCode, FleetProblem } from '@/shared/types/fleet';
import { startHelper, type HelperResult } from '@/backend/execution/flow/helperAgents/startHelper';
import { registerToolSet, type ToolSetOutcome } from '@/backend/execution/flow/toolSets';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { fleetFetch } from '@/backend/services/fleet/client';
import { FleetError, PASSING_PROBLEMS, problemFrom } from '@/backend/services/fleet/errors';
import { getLink, linkName } from '@/backend/services/fleet/links';
import { ensureAwake } from '@/backend/services/fleet/machines';
import { MEMBER_NAME, ULTRATEAM_EFFORTS } from './teamSpec';
import { createTeamChat, resolveTeamModel } from './teamChat';
import { UltrateamActionError } from './teamErrors';

/**
 * Ultrateam members on other machines (#1889). The team's board stays on the
 * machine that started the team (home). A member whose `machineId` names a
 * linked FLUJO runs its turns there, with that machine's own AIs and logins:
 *
 * 1. Home asks the member's machine to run one turn:
 *    `POST /api/ultrateam/remote/turn` through the fleet link (`fleetFetch`).
 *    The answer streams one JSON line at a time: `started`, `alive` every
 *    15 seconds while the turn runs, then `result`. Silence for 90 seconds
 *    counts as a lost connection. A machine that cannot be reached, refuses
 *    or loses contact is waited for (`unreachable`): teamRunner.ts tries the
 *    turn again later and never counts it against the member's agent.
 * 2. The member's machine runs the turn as a helper under one chat per team
 *    ("Team from <home>: <goal>"), so the person there sees its conversations.
 * 3. The member's board tools are a relay: each call goes back through the
 *    fleet link to the home board's endpoint for exactly this member,
 *    `POST /api/ultrateam/[teamId]/members/[member]/board` (MCP JSON-RPC:
 *    `tools/list`, `tools/call`). Home only answers the machine the member is
 *    on, and only for that member's own seat.
 * 4. Stopping the member at home stops the turn there
 *    (`DELETE /api/ultrateam/remote/turn`).
 */

const log = createLogger('backend/services/ultrateam/remoteMembers');

export const REMOTE_TURN_PATH = '/api/ultrateam/remote/turn';
/** How long the member's machine has to start answering (it may be waking up first). */
const CONNECT_MS = 60_000;
/** The member's machine sends a line at least this often while a turn runs. */
const HEARTBEAT_MS = 15_000;
/** No line for this long: the connection is lost and the turn counts as failed. */
const SILENCE_MS = 90_000;
/** A board tool call through the link. */
const BOARD_CALL_MS = 120_000;
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface RemoteTurnRequest {
  teamId: string;
  member: string;
  /** The team's workspace on its home machine, so the relay reaches the right board. */
  homeWorkspace: string;
  goal: string;
  label: string;
  prompt: string;
  /** The member's agent: the same conversation for every turn it takes. */
  childConversationId: string;
  continueConversation: boolean;
  model?: string;
  effort?: ModelReasoningEffort;
}

/**
 * A remote turn's result; `unreachable` says why when the member's machine could not take the turn for a passing reason (it is
 * off, busy, waking or lost contact), which is not the agent's fault. A lasting refusal (the link is gone or lacks
 * "chat", the request does not fit that machine) counts as a failed turn, so the team hears of it.
 */
export type RemoteTurnResult = HelperResult & { unreachable?: FleetErrorCode };

const PASSING_STATUSES = new Set([408, 423, 425, 429]);

/** Whether a refused or failed call to the member's machine may work by itself later. */
export function isPassingProblem(problem: FleetProblem, status?: number): boolean {
  if (PASSING_PROBLEMS.has(problem.code)) return true;
  return problem.code === 'PEER_REFUSED' || problem.code === 'INTERNAL'
    ? status === undefined || status >= 500 || PASSING_STATUSES.has(status)
    : false;
}

function failedCall(base: Pick<HelperResult, 'childConversationId'>, problem: FleetProblem, status?: number): RemoteTurnResult {
  return { ...base, status: 'failed', error: describeProblem(problem), ...(isPassingProblem(problem, status) ? { unreachable: problem.code } : {}) };
}

export type RemoteTurnLine =
  | { type: 'started'; childConversationId: string; chatConversationId: string }
  | { type: 'alive' }
  | { type: 'result'; result: HelperResult };

/** Where the member's board tools are answered on the home machine. */
export function boardEndpointPath(teamId: string, member: string, workspace: string): string {
  return `/api/ultrateam/${encodeURIComponent(teamId)}/members/${encodeURIComponent(member)}/board?workspace=${encodeURIComponent(workspace)}`;
}

/** The plain words of a fleet problem, with the peer's own words and the next step. */
export function describeProblem(problem: FleetProblem): string {
  return [problem.message, problem.detail ? `(${problem.detail})` : '', problem.action ?? ''].filter(Boolean).join(' ');
}

async function problemOf(response: Response, fallback: string): Promise<FleetProblem> {
  const body = await response.json().catch(() => null) as { error?: unknown; problem?: FleetProblem } | null;
  if (body?.problem?.message) return body.problem;
  return { code: 'PEER_REFUSED', message: fallback, ...(typeof body?.error === 'string' ? { detail: body.error } : { detail: `HTTP ${response.status}` }), at: new Date().toISOString() };
}

// ---------- Home: the machine whose board the team works on ----------

/** Asks the member's machine to stop the turn it runs for this member; a machine that cannot be reached has nothing to stop. */
export async function cancelRemoteTurn(machineId: string, request: Pick<RemoteTurnRequest, 'teamId' | 'member'>): Promise<void> {
  const query = `?teamId=${encodeURIComponent(request.teamId)}&member=${encodeURIComponent(request.member)}`;
  await fleetFetch(machineId, `${REMOTE_TURN_PATH}${query}`, { method: 'DELETE', timeoutMs: 15_000 })
    .then((response) => response.body?.cancel())
    .catch((error) => log.info('The member\'s machine could not be told to stop its turn', { machineId, error }));
}

/** Reads the turn's lines until its result; silence longer than SILENCE_MS ends it as a lost connection. */
async function readTurn(response: Response, machine: string, controller: AbortController, base: Pick<HelperResult, 'childConversationId'>): Promise<RemoteTurnResult> {
  const away = (error: string): RemoteTurnResult => ({ ...base, status: 'failed', unreachable: 'PEER_UNREACHABLE', error });
  if (!response.body) return away(`${machine} answered the turn without any content.`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const lost = away(`Lost contact with ${machine}: no word from it for ${SILENCE_MS / 1000} seconds while the turn ran.`);
  let buffered = '';
  let silent = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listen = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { silent = true; controller.abort(); void reader.cancel().catch(() => undefined); }, SILENCE_MS);
  };
  listen();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (silent) return lost;
      if (done) break;
      listen();
      buffered += decoder.decode(value, { stream: true });
      let newline = buffered.indexOf('\n');
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf('\n');
        if (!line) continue;
        let parsed: RemoteTurnLine;
        try { parsed = JSON.parse(line) as RemoteTurnLine; } catch { continue; }
        if (parsed.type === 'result') return { ...parsed.result, childConversationId: base.childConversationId };
      }
    }
    return away(`${machine} ended the turn without an answer.`);
  } catch (error) {
    if (silent) return lost;
    throw error;
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * Runs one turn of a member on its machine and waits for the result. Never throws: a machine that cannot be reached,
 * refuses or goes silent gives a failed result with its own words, marked `unreachable` so the team waits for the
 * machine instead of counting it against the member's agent. A turn that ran there and failed counts as usual.
 */
export async function runRemoteTurn(machineId: string, request: RemoteTurnRequest, signal: AbortSignal): Promise<RemoteTurnResult> {
  const base = { childConversationId: request.childConversationId };
  if (signal.aborted) return { ...base, status: 'cancelled' };
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const link = await getLink(machineId);
    const machine = link ? linkName(link) : machineId;
    await ensureAwake(machineId);
    const response = await fleetFetch(machineId, REMOTE_TURN_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify(request),
      signal: controller.signal,
      timeoutMs: CONNECT_MS,
    });
    if (!response.ok) return failedCall(base, await problemOf(response, `${machine} refused to run ${request.member}'s turn.`), response.status);
    return await readTurn(response, machine, controller, base);
  } catch (error) {
    if (signal.aborted) {
      await cancelRemoteTurn(machineId, request);
      return { ...base, status: 'cancelled' };
    }
    return failedCall(base, problemFrom(error, 'PEER_UNREACHABLE'), error instanceof FleetError ? error.status : undefined);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

// ---------- The member's machine ----------

type JsonRpcAnswer = { result?: { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean; tools?: unknown[] }; error?: { message?: string } };

/** One MCP JSON-RPC call to the home board's endpoint for this member, through the fleet link. */
async function callHomeBoard(homeMachineId: string, path: string, method: string, params: Record<string, unknown>): Promise<JsonRpcAnswer> {
  const response = await fleetFetch(homeMachineId, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    timeoutMs: BOARD_CALL_MS,
  });
  if (!response.ok) throw new FleetError(await problemOf(response, 'The team\'s home machine refused the board call.'));
  return await response.json() as JsonRpcAnswer;
}

function textOf(answer: JsonRpcAnswer): string {
  return (answer.result?.content ?? []).map((part) => part.text ?? '').join('\n');
}

export function relayToolSetName(homeMachineId: string, teamId: string, member: string): string {
  return `ultrateam-remote.${homeMachineId}.${teamId}.${member}`;
}

/** The member's board tools on this machine: every call goes to the home board through the fleet link. */
async function openBoardRelay(homeMachineId: string, request: RemoteTurnRequest): Promise<{ name: string; release: () => void }> {
  const path = boardEndpointPath(request.teamId, request.member, request.homeWorkspace);
  let listed: JsonRpcAnswer;
  try {
    listed = await callHomeBoard(homeMachineId, path, 'tools/list', {});
  } catch (error) {
    // One more try: the link may have been re-opening its inbox.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    listed = await callHomeBoard(homeMachineId, path, 'tools/list', {}).catch(() => { throw error; });
  }
  if (listed.error) throw FleetError.of('PEER_REFUSED', 'The team\'s home machine would not give this member its board tools.', { detail: listed.error.message });
  const tools = (listed.result?.tools ?? []) as ToolDefinition[];
  const name = relayToolSetName(homeMachineId, request.teamId, request.member);
  const release = registerToolSet(name, {
    tools: () => tools,
    execute: async (toolName: string, args: Record<string, unknown>): Promise<ToolSetOutcome> => {
      try {
        const answer = await callHomeBoard(homeMachineId, path, 'tools/call', { name: toolName, arguments: args ?? {} });
        if (answer.error) return { success: false, error: answer.error.message ?? 'The board refused the call.' };
        if (answer.result?.isError) return { success: false, error: textOf(answer) || 'The board refused the call.' };
        return { success: true, data: answer.result?.structuredContent ?? textOf(answer) };
      } catch (error) {
        return { success: false, error: describeProblem(problemFrom(error, 'PEER_UNREACHABLE')) };
      }
    },
  });
  return { name, release };
}

/** Checks a turn request from a linked machine; every problem is named. */
export function checkRemoteTurnRequest(input: unknown): { ok: true; request: RemoteTurnRequest } | { ok: false; error: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (value: unknown, limit = Infinity) => typeof value === 'string' && value.trim() && value.length <= limit ? value : undefined;
  const problems: string[] = [];
  if (typeof raw.teamId !== 'string' || !TEAM_ID.test(raw.teamId)) problems.push('teamId');
  if (typeof raw.member !== 'string' || !MEMBER_NAME.test(raw.member)) problems.push('member');
  if (typeof raw.homeWorkspace !== 'string' || !WORKSPACE_NAME_PATTERN.test(raw.homeWorkspace)) problems.push('homeWorkspace');
  if (typeof raw.childConversationId !== 'string' || !CONVERSATION_ID.test(raw.childConversationId)) problems.push('childConversationId');
  if (!text(raw.prompt)) problems.push('prompt');
  if (!text(raw.goal)) problems.push('goal');
  if (!text(raw.label, 200)) problems.push('label');
  if (typeof raw.continueConversation !== 'boolean') problems.push('continueConversation');
  if (raw.model !== undefined && !text(raw.model, 200)) problems.push('model');
  if (raw.effort !== undefined && !ULTRATEAM_EFFORTS.includes(raw.effort as ModelReasoningEffort)) problems.push('effort');
  if (problems.length) return { ok: false, error: `A team member's turn needs valid: ${problems.join(', ')}.` };
  return { ok: true, request: {
    teamId: raw.teamId as string, member: raw.member as string, homeWorkspace: raw.homeWorkspace as string, goal: raw.goal as string,
    label: raw.label as string, prompt: raw.prompt as string, childConversationId: raw.childConversationId as string,
    continueConversation: raw.continueConversation as boolean,
    ...(raw.model !== undefined ? { model: raw.model as string } : {}), ...(raw.effort !== undefined ? { effort: raw.effort as ModelReasoningEffort } : {}),
  } };
}

interface ServedTurn { controller: AbortController; ended: Promise<void> }
const served = globalThis as typeof globalThis & { __flujoServedTeamTurns?: Map<string, ServedTurn> };
const servedTurns = (): Map<string, ServedTurn> => (served.__flujoServedTeamTurns ??= new Map());
const servedKey = (homeMachineId: string, teamId: string, member: string) => `${homeMachineId}|${teamId}|${member}`;

/** Stops the turn this machine runs for a member of another machine's team. */
export function cancelServedTurn(homeMachineId: string, teamId: string, member: string): boolean {
  const turn = servedTurns().get(servedKey(homeMachineId, teamId, member));
  turn?.controller.abort();
  return Boolean(turn);
}

/** The chat on this machine that a team from another machine hangs its members' conversations under. */
export function remoteTeamChatId(homeMachineId: string, teamId: string): string {
  return `fleet-team-${createHash('sha256').update(`${homeMachineId}|${teamId}`).digest('hex').slice(0, 40)}`;
}

async function runServedTurn(homeMachineId: string, request: RemoteTurnRequest, signal: AbortSignal, started: (line: RemoteTurnLine) => void): Promise<HelperResult> {
  const base = { childConversationId: request.childConversationId };
  const model = await resolveTeamModel(request.model).catch((error: unknown) => {
    if (error instanceof UltrateamActionError) return error;
    throw error;
  });
  if (model instanceof UltrateamActionError) return { ...base, status: 'failed', error: model.message };
  if (!model) {
    return { ...base, status: 'failed', error: request.model
      ? `This machine has no AI called "${request.model}". Pick one of its AIs for the member.`
      : 'This machine has no AI that can use tools yet. Add one in Models on this machine, or give the member an AI.' };
  }
  const home = await getLink(homeMachineId).catch(() => null);
  const chatConversationId = await createTeamChat({
    conversationId: remoteTeamChatId(homeMachineId, request.teamId),
    title: `Team from ${home?.card.name ?? homeMachineId}: ${request.goal.split('\n')[0].slice(0, 80)}`,
    modelId: model.id,
  });
  const relay = await openBoardRelay(homeMachineId, request);
  try {
    started({ type: 'started', childConversationId: request.childConversationId, chatConversationId });
    return await startHelper({
      parentConversationId: chatConversationId,
      prompt: request.prompt,
      label: request.label,
      model: model.id,
      modelOverrides: request.effort ? { reasoningEffort: request.effort } : null,
      toolSets: [relay.name],
      deliverToParent: false,
      childConversationId: request.childConversationId,
      ...(request.continueConversation ? { continueConversation: true } : {}),
      signal,
    });
  } finally { relay.release(); }
}

/**
 * Runs one turn for a member of another machine's team and streams its lines (NDJSON). A newer turn for the same
 * member replaces an older one still running (home lost contact and tried again, or the member's task changed), and
 * starts once that one has ended, because both use the same conversation.
 */
export function serveRemoteTurn(homeMachineId: string, request: RemoteTurnRequest, requestSignal: AbortSignal): ReadableStream<Uint8Array> {
  const key = servedKey(homeMachineId, request.teamId, request.member);
  const older = servedTurns().get(key);
  older?.controller.abort();
  const controller = new AbortController();
  let end!: () => void;
  const turn: ServedTurn = { controller, ended: new Promise((resolve) => { end = resolve; }) };
  servedTurns().set(key, turn);
  const stopWithRequest = () => controller.abort();
  requestSignal.addEventListener('abort', stopWithRequest, { once: true });
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  return new ReadableStream<Uint8Array>({
    start: async (stream) => {
      const send = (line: RemoteTurnLine) => { try { stream.enqueue(encoder.encode(`${JSON.stringify(line)}\n`)); } catch { controller.abort(); } };
      heartbeat = setInterval(() => send({ type: 'alive' }), HEARTBEAT_MS);
      let result: HelperResult;
      try {
        if (older) log.info('A member\'s next turn starts once the one before has ended', { teamId: request.teamId, member: request.member });
        await older?.ended;
        result = await runServedTurn(homeMachineId, request, controller.signal, send);
      } catch (error) {
        const problem = problemFrom(error, 'PEER_UNREACHABLE');
        result = { childConversationId: request.childConversationId, status: 'failed', error: describeProblem(problem) };
      }
      clearInterval(heartbeat);
      requestSignal.removeEventListener('abort', stopWithRequest);
      if (servedTurns().get(key) === turn) servedTurns().delete(key);
      end();
      send({ type: 'result', result });
      try { stream.close(); } catch { /* the caller went away */ }
    },
    cancel: () => {
      clearInterval(heartbeat);
      controller.abort();
    },
  });
}
