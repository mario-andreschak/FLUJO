import { McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isClosing } from '@/backend/closing';
import { isParkAbortSignal } from '@/backend/execution/flow/cancellation';
import { isRunToolScriptName } from '@/backend/execution/flow/codeMode/codeModeTool';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { liveRunState } from '@/backend/execution/flow/handlers/reportProblemTool';
import { keepLinkedCall, stopLinkedRun, type LinkedCall } from '@/backend/execution/flow/linkedAsk';
import type { SharedState } from '@/backend/execution/flow/types';
import { ownToolCallInFlight, toolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { MAX_TIMEOUT_MS } from '@/backend/services/mcp/toolTimeout';
import { FleetModelError, unfinishedRun } from '@/backend/services/model/adapters/fleetModelError';
import { refusalOf } from '@/backend/services/model/adapters/fleetResponsesClient';
import { FLEET_UNREACHABLE_STATUS, type FleetErrorText } from '@/shared/fleetModels';
import { KEEPALIVE_MS } from '@/shared/openaiResponses/sseStream';
import type { FleetProblem } from '@/shared/types/fleet';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { askUntilEnded, newAskNumber, type EndedOutcome } from './askUntilEnded';
import { fleetFetch } from './client';
import { FleetError, isFleetError, lockedThere } from './errors';
import { getLink, linkName } from './links';
import { LONGEST_CALL_MS } from './patientFetch';
import { relayMcpPath } from './relayPaths';
import { FLEET_APP_CALL_HEADER, FLEET_APP_CALL_KEPT, type KeptAppProgress } from './wire';

const SILENT_MS = 4 * KEEPALIVE_MS;
const MAX_RETRY_WAIT_MS = 5_000;
const TAKEN_TIMEOUT_MS = 10_000;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const problemError = (problem: FleetProblem): FleetModelError =>
  new FleetModelError(problem.message, { code: 'fleet-problem', problem: problem.code, said: problem.message }, undefined, problem.code, problem.undelivered, problem);

interface AppStreamOutcome extends EndedOutcome {
  result?: CallToolResult;
  rpcError?: { code: number; message: string; data?: unknown };
}

export class BrokenRemoteAppCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrokenRemoteAppCallError';
  }
}

export class RemoteAppCallTimedOutError extends Error {
  constructor(readonly timeoutSeconds: number) {
    super(`Timed out after ${timeoutSeconds} seconds`);
    this.name = 'RemoteAppCallTimedOutError';
  }
}

class EarlyToolRefusal extends Error {
  constructor(readonly response: MCPServiceResponse) {
    super(response.error ?? 'Tool call refused');
  }
}

function callContext(
  conversationId?: string,
  explicit?: { runId?: string; toolCallId?: string },
): { state?: SharedState; toolCallId?: string } {
  const inFlight = ownToolCallInFlight() ?? toolCallOfRun();
  const toolCallId = explicit?.toolCallId ?? inFlight?.toolCallId;
  const runId = explicit?.runId ?? inFlight?.runId;
  const chatId = conversationId ?? inFlight?.conversationId;
  const state = (runId || chatId)
    ? liveRunState({ runId, conversationId: chatId })
    : undefined;
  return { state, toolCallId };
}

function matchingBefore(
  state: SharedState | undefined,
  toolCallId: string | undefined,
  relay: { machineId: string; server: string },
  toolName?: string,
): LinkedCall | undefined {
  const before = toolCallId ? state?.linkedCalls?.[toolCallId] : undefined;
  if (!before || !before.id || before.machineId !== relay.machineId || before.server !== relay.server) return undefined;
  if (toolName && before.tool && before.tool !== toolName) return undefined;
  return before;
}

export function hasResumedLinkedAppCall(
  relay: { machineId: string; server: string },
  conversationId?: string,
  toolName?: string,
  explicit?: { runId?: string; toolCallId?: string },
): boolean {
  const { state, toolCallId } = callContext(conversationId, explicit);
  return matchingBefore(state, toolCallId, relay, toolName) !== undefined;
}

function canResumeInChat(state: SharedState, toolCallId: string): boolean {
  const call = state.messages
    .flatMap(message => (message.role === 'assistant' ? message.tool_calls ?? [] : []))
    .find(entry => entry.id === toolCallId);
  return call?.type === 'function' && !isRunToolScriptName(call.function.name);
}

function parseSseData(block: string): Json | undefined {
  const payload = block
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n');
  if (!payload) return undefined;
  try {
    const parsed: unknown = JSON.parse(payload);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function applyRpcFrame(
  data: Json,
  outcome: AppStreamOutcome,
  onProgress: (progress: KeptAppProgress) => void,
): boolean {
  if (data.method === 'notifications/progress' && isObject(data.params)) {
    const progress = typeof data.params.progress === 'number' ? data.params.progress : 0;
    const total = typeof data.params.total === 'number' ? data.params.total : undefined;
    const message = typeof data.params.message === 'string' ? data.params.message : undefined;
    onProgress({ progress, ...(total === undefined ? {} : { total }), ...(message === undefined ? {} : { message }) });
    return false;
  }
  if (data.method !== undefined || (!('result' in data) && !('error' in data))) return false;
  outcome.ended = true;
  if (isObject(data.error) && typeof data.error.code === 'number') {
    outcome.rpcError = {
      code: data.error.code,
      message: typeof data.error.message === 'string' ? data.error.message : 'Downstream MCP request failed',
      ...(data.error.data === undefined ? {} : { data: data.error.data }),
    };
  } else {
    outcome.result = (isObject(data.result) ? data.result : { content: [] }) as CallToolResult;
  }
  return true;
}

async function readAppCallResponse(
  response: Response,
  callId: string,
  kept: boolean,
  signal: AbortSignal | undefined,
  onProgress: (progress: KeptAppProgress) => void,
): Promise<AppStreamOutcome> {
  const outcome: AppStreamOutcome = {
    ended: false,
    responseId: callId,
    ...(kept ? { mark: { kept: true } } : {}),
  };
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body: unknown = await response.json().catch(() => undefined);
    if (isObject(body)) applyRpcFrame(body, outcome, onProgress);
    return outcome;
  }
  if (!response.body) return outcome;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();

  try {
    for (;;) {
      const silence = kept ? setTimeout(() => { void reader.cancel().catch(() => undefined); }, SILENT_MS) : undefined;
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      clearTimeout(silence);
      signal?.throwIfAborted();
      buffered = (buffered + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n');
      for (let end = buffered.indexOf('\n\n'); end >= 0; end = buffered.indexOf('\n\n')) {
        const frame = parseSseData(buffered.slice(0, end));
        buffered = buffered.slice(end + 2);
        if (frame && applyRpcFrame(frame, outcome, onProgress)) {
          await reader.cancel().catch(() => undefined);
          return outcome;
        }
      }
      if (done) {
        const trailing = buffered.trim() ? parseSseData(buffered) : undefined;
        if (trailing) applyRpcFrame(trailing, outcome, onProgress);
        return outcome;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

async function acknowledgeTaken(machineId: string, basePath: string, callId: string): Promise<void> {
  await fleetFetch(machineId, `${basePath}?call=${encodeURIComponent(callId)}`, {
    method: 'DELETE',
    timeoutMs: TAKEN_TIMEOUT_MS,
  }).then(res => res.body?.cancel()).catch(() => undefined);
}

export type PreparedRemoteAppCall =
  | { kind: 'ready'; params: Record<string, unknown> }
  | { kind: 'refused'; response: MCPServiceResponse };

export interface CallAppThereInput {
  relay: { machineId: string; server: string };
  toolName: string;
  prepare: () => Promise<PreparedRemoteAppCall>;
  timeoutMs: number;
  hasInFlightLimit: boolean;
  onProgress?: (progress: KeptAppProgress) => void;
  signal?: AbortSignal;
  conversationId?: string;
}

export async function callAppThere(input: CallAppThereInput): Promise<{ result: CallToolResult } | { refused: MCPServiceResponse }> {
  const { relay, toolName, prepare, timeoutMs, hasInFlightLimit, onProgress, signal: callerSignal, conversationId } = input;
  const { state, toolCallId } = callContext(conversationId);
  const resumed = matchingBefore(state, toolCallId, relay, toolName);
  let usedId = resumed?.id ?? newAskNumber();
  const basePath = relayMcpPath(relay.server);
  const link = await getLink(relay.machineId, { includeRevoked: true });
  const machine = { id: relay.machineId, name: link ? linkName(link) : relay.machineId };
  const chat = state?.conversationId ?? conversationId;

  const ownTimeout = !hasInFlightLimit && timeoutMs > 0 && timeoutMs < MAX_TIMEOUT_MS ? new AbortController() : undefined;
  let timeoutTimer = ownTimeout ? setTimeout(() => ownTimeout.abort(), timeoutMs) : undefined;
  timeoutTimer?.unref?.();
  const resetOwnTimeout = () => {
    if (!ownTimeout) return;
    clearTimeout(timeoutTimer);
    timeoutTimer = setTimeout(() => ownTimeout.abort(), timeoutMs);
    timeoutTimer.unref?.();
  };
  const effectiveSignal = combineAbortSignals(callerSignal, ownTimeout?.signal);

  let isAway = false;
  const onReachable = (isReachable: boolean, there?: FleetErrorText) => {
    isAway = !isReachable;
    if (chat) {
      executionEventBus.emit(chat, {
        type: 'model:status',
        kind: FLEET_UNREACHABLE_STATUS,
        state: isReachable ? 'back' : 'waiting',
        app: machine.name,
        toolCallId,
        ...(there ? { there } : {}),
      });
    }
  };

  let prepared: PreparedRemoteAppCall | undefined;
  const getPrepared = async (): Promise<Record<string, unknown>> => {
    prepared ??= await prepare();
    if (prepared.kind === 'refused') throw new EarlyToolRefusal(prepared.response);
    return prepared.params;
  };

  let seenProgress = 0;
  let wasKept = false;

  try {
    if (!resumed) {
      await getPrepared();
      if (state && toolCallId && canResumeInChat(state, toolCallId)) {
        await keepLinkedCall(state, toolCallId, {
          machineId: relay.machineId,
          callAs: relay.server,
          server: relay.server,
          tool: toolName,
          id: usedId,
        });
      }
    }

    const outcome = await askUntilEnded<AppStreamOutcome>({
      machine,
      id: usedId,
      body: {},
      isAsked: resumed !== undefined,
      isAgent: true,
      signal: effectiveSignal,
      waits: Boolean(resumed || state),
      maxWaitMs: MAX_RETRY_WAIT_MS,
      news: () => seenProgress,
      onKept: keptId => {
        usedId = keptId;
        wasKept = true;
      },
      onReachable,
      send: async (callId, body, heard) => {
        usedId = callId;
        let response: Response;
        if (body === undefined) {
          response = await fleetFetch(machine.id, `${basePath}?call=${encodeURIComponent(callId)}&after=${seenProgress}`, {
            method: 'GET',
            headers: {
              accept: 'application/json, text/event-stream',
              [FLEET_APP_CALL_HEADER]: callId,
            },
            signal: effectiveSignal,
            timeoutMs: LONGEST_CALL_MS,
          }).catch((error: unknown) => {
            throw isFleetError(error) ? problemError(error.problem) : error;
          });
        } else {
          const params = await getPrepared();
          response = await fleetFetch(machine.id, basePath, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              [FLEET_APP_CALL_HEADER]: callId,
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { ...params, _meta: { progressToken: 1 } },
            }),
            signal: effectiveSignal,
            timeoutMs: LONGEST_CALL_MS,
          }).catch((error: unknown) => {
            throw isFleetError(error) ? problemError(error.problem) : error;
          });
        }

        const kept = response.headers.get(FLEET_APP_CALL_HEADER) === FLEET_APP_CALL_KEPT;
        if (kept) wasKept = true;
        if (body === undefined && !kept && (response.ok || response.status === 405 || response.status === 404)) {
          await response.body?.cancel().catch(() => undefined);
          throw unfinishedRun('cut-off', machine);
        }

        if (!response.ok) {
          if (response.status === 423) {
            const locked = lockedThere();
            throw new FleetModelError(locked.message, { code: 'locked', machineId: machine.id, machineName: machine.name }, 423, 'LOCKED', body !== undefined, locked.problem);
          }
          const { said, code } = await refusalOf(response);
          if (code === 'fleet_cut_off') {
            await acknowledgeTaken(machine.id, basePath, callId);
            throw unfinishedRun('cut-off', machine);
          }
          if (code === 'request_stopped') {
            throw unfinishedRun('stopped-there', machine);
          }
          if (response.status === 404 && !kept && body !== undefined) {
            throw problemError(FleetError.of('APP_OFF_THERE', 'This app is switched off there, or it is no longer there.', {
              action: 'Switch it on there under Apps, or remove it here.',
            }).problem);
          }
          throw new FleetModelError(
            said || `${machine.name} could not run this tool.`,
            { code: 'refused', machineId: machine.id, machineName: machine.name, ...(said ? { said } : {}) },
            response.status,
            code,
          );
        }

        heard();
        return readAppCallResponse(response, callId, kept, effectiveSignal, update => {
          seenProgress += 1;
          resetOwnTimeout();
          onProgress?.(update);
        });
      },
    });

    if (wasKept || outcome.mark?.kept) {
      await acknowledgeTaken(machine.id, basePath, usedId);
    }
    if (outcome.rpcError) {
      throw new McpError(outcome.rpcError.code, outcome.rpcError.message, outcome.rpcError.data);
    }
    return { result: outcome.result ?? { content: [] } };
  } catch (error) {
    if (error instanceof EarlyToolRefusal) return { refused: error.response };
    const parked = isClosing() || isParkAbortSignal(callerSignal);
    if (ownTimeout?.signal.aborted && !callerSignal?.aborted) {
      void stopLinkedRun(machine.id, usedId, relay.server);
      throw new RemoteAppCallTimedOutError(Math.max(1, Math.round(timeoutMs / 1000)));
    }
    if (callerSignal?.aborted && !parked) {
      void stopLinkedRun(machine.id, usedId, relay.server);
    }
    if (error instanceof FleetModelError && (error.text.code === 'cut-off' || error.text.code === 'run-gone')) {
      throw new BrokenRemoteAppCallError(error.message);
    }
    throw error;
  } finally {
    clearTimeout(timeoutTimer);
    if (isAway) onReachable(true);
    const parked = isClosing() || isParkAbortSignal(callerSignal);
    if (!parked && state?.linkedCalls && toolCallId) {
      const { [toolCallId]: _ended, ...others } = state.linkedCalls;
      state.linkedCalls = Object.keys(others).length > 0 ? others : undefined;
    }
  }
}
