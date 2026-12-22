import { randomUUID } from 'node:crypto';
import type {
  A2AAgentCard,
  A2AInvokeResult,
  A2AJsonRpcResponse,
  A2AMessage,
  A2ATask,
  A2ATaskState,
} from '@/shared/types/a2a';
import { fleetFetch } from '@/backend/services/fleet/client';
import { askMachine } from '@/backend/services/fleet/remoteWork';
import { extractTextFromA2AParts, normalizeIncomingA2AParts } from './server';

const DEFAULT_DISCOVER_TIMEOUT_MS = 15_000;
const DEFAULT_INVOKE_TIMEOUT_MS = 300_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface A2AClientOptions {
  authToken?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function parseHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`"${raw}" is not a valid HTTP(S) URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('A2A agent URLs must use http:// or https://.');
  }
  return parsed;
}

function authHeaders(authToken?: string): Record<string, string> {
  return authToken?.trim()
    ? { authorization: authToken.trim().toLowerCase().startsWith('bearer ') ? authToken.trim() : `Bearer ${authToken.trim()}` }
    : {};
}

async function readBoundedText(response: Response): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
    throw new Error('A2A peer response exceeded 4 MB.');
  }
  return text;
}

export function validateAgentCard(raw: unknown, baseOrigin: string): A2AAgentCard {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Agent Card must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('Agent Card is missing "name".');
  }
  if (typeof obj.url !== 'string' || !obj.url.trim()) {
    throw new Error('Agent Card is missing "url".');
  }
  const endpointUrl = new URL(obj.url.trim(), baseOrigin);
  if (endpointUrl.protocol !== 'http:' && endpointUrl.protocol !== 'https:') {
    throw new Error('Agent Card endpoint URL must use http:// or https://.');
  }

  const rawSkills = Array.isArray(obj.skills) ? obj.skills : [];
  const skills = rawSkills
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && !Array.isArray(s)))
    .filter((s) => typeof s.id === 'string' && typeof s.name === 'string')
    .map((s) => ({
      id: String(s.id),
      name: String(s.name),
      description: typeof s.description === 'string' ? s.description : '',
      tags: Array.isArray(s.tags) ? s.tags.filter((t): t is string => typeof t === 'string') : [],
      ...(Array.isArray(s.examples)
        ? { examples: s.examples.filter((e): e is string => typeof e === 'string') }
        : {}),
    }));

  const caps =
    obj.capabilities && typeof obj.capabilities === 'object' && !Array.isArray(obj.capabilities)
      ? (obj.capabilities as Record<string, unknown>)
      : {};

  return {
    ...(typeof obj.protocolVersion === 'string' ? { protocolVersion: obj.protocolVersion } : {}),
    name: obj.name.trim(),
    description: typeof obj.description === 'string' ? obj.description : '',
    url: endpointUrl.toString(),
    ...(obj.preferredTransport === 'JSONRPC' || obj.preferredTransport === 'GRPC' || obj.preferredTransport === 'HTTP+JSON'
      ? { preferredTransport: obj.preferredTransport }
      : {}),
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '0.0.0',
    capabilities: {
      streaming: Boolean(caps.streaming),
      pushNotifications: Boolean(caps.pushNotifications),
      stateTransitionHistory: Boolean(caps.stateTransitionHistory),
    },
    defaultInputModes: Array.isArray(obj.defaultInputModes)
      ? obj.defaultInputModes.filter((m): m is string => typeof m === 'string')
      : ['text'],
    defaultOutputModes: Array.isArray(obj.defaultOutputModes)
      ? obj.defaultOutputModes.filter((m): m is string => typeof m === 'string')
      : ['text'],
    skills,
  };
}

export async function discoverA2AAgentCard(
  urlInput: string,
  options: A2AClientOptions = {},
): Promise<{ card: A2AAgentCard; cardUrl: string; endpointUrl: string }> {
  const base = parseHttpUrl(urlInput);
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS;

  const candidates: string[] = [];
  const trimmedPath = base.pathname.replace(/\/+$/, '');
  if (trimmedPath.endsWith('.json') || trimmedPath.endsWith('/card')) {
    candidates.push(base.toString());
  }
  candidates.push(
    new URL('/.well-known/agent-card.json', base.origin).toString(),
    new URL('/.well-known/agent.json', base.origin).toString(),
    new URL('/v1/a2a/card', base.origin).toString(),
  );
  if (!candidates.includes(base.toString())) {
    candidates.push(base.toString());
  }

  const errors: string[] = [];
  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    try {
      const response = await fetcher(candidate, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...authHeaders(options.authToken),
        },
        signal,
        cache: 'no-store',
      });
      if (!response.ok) {
        errors.push(`${candidate} -> HTTP ${response.status}`);
        continue;
      }
      const raw = JSON.parse(await readBoundedText(response));
      const card = validateAgentCard(raw, new URL(candidate).origin);
      return { card, cardUrl: candidate, endpointUrl: card.url };
    } catch (error) {
      errors.push(`${candidate} -> ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Could not discover an A2A Agent Card at ${base.origin} (${errors[0] ?? 'no response'}).`);
}

export function extractAnswerFromA2AResult(result: unknown): {
  answer: string;
  contextId: string;
  taskId?: string;
  state: A2ATaskState;
  task?: A2ATask;
} {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('A2A peer returned a non-object JSON-RPC result.');
  }
  const obj = result as Record<string, unknown>;

  if (obj.kind === 'message' || Array.isArray(obj.parts)) {
    const parts = normalizeIncomingA2AParts(obj.parts);
    return {
      answer: extractTextFromA2AParts(parts),
      contextId: typeof obj.contextId === 'string' && obj.contextId ? obj.contextId : `ctx_${randomUUID()}`,
      ...(typeof obj.taskId === 'string' ? { taskId: obj.taskId } : {}),
      state: 'completed',
    };
  }

  const taskId = typeof obj.id === 'string' ? obj.id : undefined;
  const contextId =
    (typeof obj.contextId === 'string' && obj.contextId)
    || (typeof obj.sessionId === 'string' && obj.sessionId)
    || `ctx_${randomUUID()}`;
  const statusObj =
    obj.status && typeof obj.status === 'object' && !Array.isArray(obj.status)
      ? (obj.status as Record<string, unknown>)
      : {};
  const state = (typeof statusObj.state === 'string' ? statusObj.state : 'completed') as A2ATaskState;

  const artifactTexts: string[] = [];
  if (Array.isArray(obj.artifacts)) {
    for (const artifact of obj.artifacts) {
      if (artifact && typeof artifact === 'object' && 'parts' in artifact) {
        const text = extractTextFromA2AParts(normalizeIncomingA2AParts((artifact as { parts: unknown }).parts));
        if (text) artifactTexts.push(text);
      }
    }
  }

  let statusText = '';
  if (statusObj.message && typeof statusObj.message === 'object' && 'parts' in statusObj.message) {
    statusText = extractTextFromA2AParts(
      normalizeIncomingA2AParts((statusObj.message as { parts: unknown }).parts),
    );
  }

  let historyText = '';
  if (Array.isArray(obj.history)) {
    const lastAgent = [...obj.history]
      .reverse()
      .find((entry) => entry && typeof entry === 'object' && (entry as { role?: unknown }).role === 'agent') as
      | { parts?: unknown }
      | undefined;
    if (lastAgent) {
      historyText = extractTextFromA2AParts(normalizeIncomingA2AParts(lastAgent.parts));
    }
  }

  const answer = artifactTexts.join('\n\n').trim() || statusText || historyText;
  const projectedTask: A2ATask = {
    kind: 'task',
    id: taskId ?? `task_${randomUUID()}`,
    contextId,
    status: {
      state,
      timestamp: typeof statusObj.timestamp === 'string' ? statusObj.timestamp : new Date().toISOString(),
    },
  };
  return {
    answer,
    contextId,
    ...(taskId ? { taskId } : {}),
    state,
    task: projectedTask,
  };
}

export async function invokeA2AEndpoint(
  endpointUrl: string,
  input: {
    message: string;
    contextId?: string;
    taskId?: string;
    skillId?: string;
  },
  options: A2AClientOptions = {},
): Promise<A2AInvokeResult> {
  const url = parseHttpUrl(endpointUrl);
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS;

  const contextId = input.contextId?.trim() || `ctx_${randomUUID()}`;
  const message: A2AMessage = {
    kind: 'message',
    messageId: `msg_${randomUUID()}`,
    role: 'user',
    parts: [{ kind: 'text', text: input.message }],
    contextId,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.skillId ? { metadata: { skillId: input.skillId } } : {}),
  };

  const rpcBody = {
    jsonrpc: '2.0',
    id: `rpc_${randomUUID()}`,
    method: 'message/send',
    params: {
      message,
      ...(input.skillId ? { metadata: { skillId: input.skillId } } : {}),
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;

  let response: Response;
  let text: string;
  try {
    response = await fetcher(url.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders(options.authToken),
      },
      body: JSON.stringify(rpcBody),
      signal,
      cache: 'no-store',
    });
    text = await readBoundedText(response);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`A2A endpoint answered with HTTP ${response.status}: ${text.slice(0, 500)}`);
  }

  const parsed = JSON.parse(text) as A2AJsonRpcResponse;
  if ('error' in parsed && parsed.error) {
    throw new Error(`A2A error (${parsed.error.code}): ${parsed.error.message}`);
  }
  if (!('result' in parsed)) {
    throw new Error('A2A endpoint returned an invalid JSON-RPC 2.0 response.');
  }

  const extracted = extractAnswerFromA2AResult(parsed.result);
  if (extracted.state === 'failed' || extracted.state === 'rejected') {
    throw new Error(extracted.answer || `A2A task ended in state "${extracted.state}".`);
  }
  return extracted;
}

/**
 * Invoke an agent or model on a linked Fleet machine using A2A JSON-RPC over the
 * signed Ed25519 Fleet transport (`POST /v1/a2a`), falling back cleanly to
 * `/v1/chat/completions` when talking to an older pre-A2A FLUJO machine.
 */
export async function invokeFleetA2A(
  machineId: string,
  input: {
    message: string;
    target?: string;
    targetKind?: 'agent' | 'model';
    contextId?: string;
    timeoutSeconds?: number;
    signal?: AbortSignal;
  },
): Promise<A2AInvokeResult> {
  const timeoutSeconds = Math.min(3600, Math.max(10, Math.round(input.timeoutSeconds ?? 300)));
  const contextId = input.contextId?.trim() || `ctx_${randomUUID()}`;
  const skillId =
    input.targetKind === 'model' && input.target && !input.target.startsWith('model:') && !input.target.startsWith('model-')
      ? `model:${input.target}`
      : input.target;

  const rpcBody = {
    jsonrpc: '2.0',
    id: `rpc_${randomUUID()}`,
    method: 'message/send',
    params: {
      message: {
        kind: 'message',
        messageId: `msg_${randomUUID()}`,
        role: 'user',
        parts: [{ kind: 'text', text: input.message }],
        contextId,
        ...(skillId ? { metadata: { skillId } } : {}),
      },
      ...(skillId ? { metadata: { skillId } } : {}),
    },
  };

  const response = await fleetFetch(machineId, '/v1/a2a', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(rpcBody),
    timeoutMs: timeoutSeconds * 1000,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  if (response.status === 404 || response.status === 405) {
    await response.body?.cancel().catch(() => undefined);
    const legacy = await askMachine(machineId, {
      message: input.message,
      ...(input.targetKind === 'model' ? { model: input.target } : input.target ? { agent: input.target } : {}),
      ...(input.contextId && /^[A-Za-z0-9_-]{1,64}$/.test(input.contextId)
        ? { conversationId: input.contextId }
        : {}),
      timeoutSeconds,
    });
    return {
      answer: legacy.answer,
      contextId: legacy.conversationId ?? contextId,
      state: 'completed',
    };
  }

  const text = await readBoundedText(response);
  if (!response.ok) {
    throw new Error(`Fleet A2A call failed (HTTP ${response.status}): ${text.slice(0, 500)}`);
  }

  const parsed = JSON.parse(text) as A2AJsonRpcResponse;
  if ('error' in parsed && parsed.error) {
    throw new Error(`Fleet A2A error (${parsed.error.code}): ${parsed.error.message}`);
  }
  if (!('result' in parsed)) {
    throw new Error('Fleet machine returned an invalid A2A JSON-RPC response.');
  }
  const extracted = extractAnswerFromA2AResult(parsed.result);
  if (extracted.state === 'failed' || extracted.state === 'rejected') {
    throw new Error(extracted.answer || `Fleet A2A task ended in state "${extracted.state}".`);
  }
  return extracted;
}
