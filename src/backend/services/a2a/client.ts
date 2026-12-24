import { randomUUID } from 'node:crypto';
import type {
  A2AAgentCard,
  A2AInvokeResult,
  A2AJsonRpcResponse,
  A2AMessage,
  A2ATask,
  A2ATaskState,
} from '@/shared/types/a2a';
import { extractTextFromA2AParts, normalizeIncomingA2AParts } from './protocol';
import { patientA2AFetch } from './transport';

const DEFAULT_DISCOVER_TIMEOUT_MS = 15_000;
const DEFAULT_INVOKE_TIMEOUT_MS = 300_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const INITIAL_TASK_POLL_INTERVAL_MS = 250;
const MAX_TASK_POLL_INTERVAL_MS = 5_000;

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
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('A2A peer response exceeded 4 MB.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error('A2A peer response exceeded 4 MB.');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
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
  if (endpointUrl.origin !== new URL(baseOrigin).origin) {
    throw new Error('Agent Card endpoint URL must use the same origin as the card.');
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
        redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400) {
        errors.push(`${candidate} -> refused redirect to ${response.headers.get('location') ?? 'another address'}`);
        continue;
      }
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
  const state = (
    typeof statusObj.state === 'string'
      ? statusObj.state
      : obj.kind === 'task'
        ? 'unknown'
        : 'completed'
  ) as A2ATaskState;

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
    let lastUserIndex = -1;
    for (let index = obj.history.length - 1; index >= 0; index -= 1) {
      const entry = obj.history[index];
      if (entry && typeof entry === 'object' && (entry as { role?: unknown }).role === 'user') {
        lastUserIndex = index;
        break;
      }
    }
    const lastAgent = lastUserIndex >= 0
      ? obj.history
          .slice(lastUserIndex + 1)
          .reverse()
          .find((entry) => entry && typeof entry === 'object' && (entry as { role?: unknown }).role === 'agent') as
            | { parts?: unknown }
            | undefined
      : undefined;
    if (lastAgent) {
      historyText = extractTextFromA2AParts(normalizeIncomingA2AParts(lastAgent.parts));
    }
  }

  const artifactText = artifactTexts.join('\n\n').trim();
  const questionText = statusText || historyText;
  const answer = state === 'input-required'
    ? artifactText && questionText && artifactText !== questionText
      ? `${artifactText}\n\n${questionText}`
      : artifactText || questionText
    : ['auth-required', 'canceled', 'failed', 'rejected'].includes(state)
      ? statusText || artifactText || historyText
      : artifactText || statusText || historyText;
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

async function postA2AJsonRpc(
  url: URL,
  method: string,
  params: Record<string, unknown>,
  options: A2AClientOptions,
  signal: AbortSignal,
): Promise<unknown> {
  const fetcher = options.fetcher ?? patientA2AFetch;
  const response = await fetcher(url.toString(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...authHeaders(options.authToken),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: `rpc_${randomUUID()}`, method, params }),
    signal,
    cache: 'no-store',
    redirect: 'manual',
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error('A2A endpoint tried to redirect the request. Update the peer URL to its final address.');
  }
  const text = await readBoundedText(response);
  if (!response.ok) {
    throw new Error(`A2A endpoint answered with HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  let parsed: A2AJsonRpcResponse;
  try {
    parsed = JSON.parse(text) as A2AJsonRpcResponse;
  } catch {
    throw new Error('A2A endpoint returned invalid JSON.');
  }
  if ('error' in parsed && parsed.error) {
    throw new Error(`A2A error (${parsed.error.code}): ${parsed.error.message}`);
  }
  if (!('result' in parsed)) {
    throw new Error('A2A endpoint returned an invalid JSON-RPC 2.0 response.');
  }
  return parsed.result;
}

function waitForTaskPoll(signal: AbortSignal, attempt: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const interval = Math.min(
      MAX_TASK_POLL_INTERVAL_MS,
      INITIAL_TASK_POLL_INTERVAL_MS * (2 ** Math.max(0, attempt - 4)),
    );
    const timer = setTimeout(finish, interval);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('The A2A call was aborted.', 'AbortError'));
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function completedA2AResult(result: ReturnType<typeof extractAnswerFromA2AResult>): A2AInvokeResult {
  const answer = result.answer.trim();
  if (result.state === 'completed') {
    if (!answer) throw new Error('A2A peer completed the task with an empty answer. Try the task on the peer itself.');
    return { ...result, answer };
  }
  if (result.state === 'input-required') {
    if (!answer) throw new Error('A2A peer requested input without saying what it needs. Open the peer and answer there.');
    return { ...result, answer };
  }
  if (result.state === 'auth-required') {
    throw new Error(answer || 'A2A peer requires authentication. Update its bearer token and try again.');
  }
  if (result.state === 'canceled') {
    throw new Error(answer || 'A2A peer canceled the task before it produced an answer.');
  }
  if (result.state === 'rejected') {
    throw new Error(answer || 'A2A peer rejected the task. Check the peer\'s access rules and try again.');
  }
  if (result.state === 'failed') {
    throw new Error(answer || 'A2A peer failed the task. Open the peer for its error details.');
  }
  throw new Error(`A2A peer returned unsupported task state "${result.state}".`);
}

export async function streamA2AEndpointText(
  endpointUrl: string,
  input: {
    message: string;
    contextId?: string;
    taskId?: string;
    skillId?: string;
  },
  onText: (text: string) => void,
  options: A2AClientOptions = {},
): Promise<{ contextId: string; taskId?: string; state: A2ATaskState }> {
  const url = parseHttpUrl(endpointUrl);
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
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(new DOMException('The A2A stream timed out.', 'TimeoutError')),
    timeoutMs,
  );
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  let remoteTaskId = input.taskId;
  try {
    const response = await (options.fetcher ?? patientA2AFetch)(url.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
        ...authHeaders(options.authToken),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: `rpc_${randomUUID()}`,
        method: 'message/stream',
        params: {
          message,
          ...(input.skillId ? { metadata: { skillId: input.skillId } } : {}),
        },
      }),
      signal,
      cache: 'no-store',
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error('A2A endpoint tried to redirect the stream.');
    }
    if (!response.ok) {
      throw new Error(`A2A endpoint answered with HTTP ${response.status}: ${(await readBoundedText(response)).slice(0, 500)}`);
    }
    if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      const raw = JSON.parse(await readBoundedText(response)) as A2AJsonRpcResponse;
      if ('error' in raw) throw new Error(`A2A error (${raw.error.code}): ${raw.error.message}`);
      const result = completedA2AResult(extractAnswerFromA2AResult(raw.result));
      onText(result.answer);
      return { contextId: result.contextId, ...(result.taskId ? { taskId: result.taskId } : {}), state: result.state };
    }
    if (!response.body) throw new Error('A2A endpoint returned an empty event stream.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let totalBytes = 0;
    let finalState: A2ATaskState | undefined;
    let finalContextId = contextId;
    let emittedText = '';
    let finalText = '';
    let finalEventSeen = false;
    const streamedArtifactText = new Map<string, string>();
    const emitPiece = (text: string) => {
      if (!text) return;
      emittedText += text;
      onText(text);
    };
    const emitFinalAnswer = (text: string) => {
      if (!text) return;
      finalText = text;
      let finalIndex = 0;
      let streamedPrefixMatches = Boolean(emittedText);
      for (const character of emittedText) {
        if (/\s/.test(character)) continue;
        while (finalIndex < text.length && /\s/.test(text[finalIndex])) finalIndex += 1;
        if (!text.startsWith(character, finalIndex)) {
          streamedPrefixMatches = false;
          break;
        }
        finalIndex += character.length;
      }
      const remainder = streamedPrefixMatches ? text.slice(finalIndex) : text;
      emitPiece(streamedPrefixMatches && !remainder.trim() ? '' : remainder);
    };
    const consume = (frame: string) => {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) return;
      const rpc = JSON.parse(data) as A2AJsonRpcResponse;
      if ('error' in rpc) throw new Error(`A2A error (${rpc.error.code}): ${rpc.error.message}`);
      const event = rpc.result as Record<string, unknown>;
      if (typeof event.taskId === 'string') remoteTaskId = event.taskId;
      if (typeof event.contextId === 'string') finalContextId = event.contextId;
      if (event.kind === 'message' || event.kind === 'task') {
        const result = extractAnswerFromA2AResult(event);
        remoteTaskId = result.taskId ?? remoteTaskId;
        finalContextId = result.contextId;
        if (event.kind === 'message') {
          finalState = 'completed';
          finalEventSeen = true;
          emitFinalAnswer(result.answer);
        } else if (!['submitted', 'working'].includes(result.state)) {
          finalState = result.state;
          finalEventSeen = true;
          if (['completed', 'input-required'].includes(result.state)) {
            emitFinalAnswer(result.answer);
          } else {
            finalText = result.answer;
          }
        }
        return;
      }
      if (event.kind === 'artifact-update' && event.artifact && typeof event.artifact === 'object') {
        const artifact = event.artifact as Record<string, unknown>;
        const artifactId = typeof artifact.artifactId === 'string' ? artifact.artifactId : undefined;
        const text = normalizeIncomingA2AParts(artifact.parts)
          .map((part) => part.kind === 'text' ? part.text : JSON.stringify(part.data))
          .join('\n\n');
        const priorText = artifactId ? streamedArtifactText.get(artifactId) : undefined;
        emitPiece(event.append === false && priorText !== undefined && text.startsWith(priorText)
          ? text.slice(priorText.length)
          : text);
        if (artifactId) {
          streamedArtifactText.set(artifactId, event.append === false ? text : `${priorText ?? ''}${text}`);
        }
      }
      if (event.kind === 'status-update' && event.status && typeof event.status === 'object') {
        const status = event.status as Record<string, unknown>;
        if (event.final === true && typeof status.state === 'string') {
          finalState = status.state as A2ATaskState;
          finalEventSeen = true;
          if (status.message && typeof status.message === 'object') {
            const statusMessage = status.message as Record<string, unknown>;
            const statusText = extractTextFromA2AParts(normalizeIncomingA2AParts(statusMessage.parts));
            if (['completed', 'input-required'].includes(finalState)) {
              emitFinalAnswer(statusText);
            } else {
              finalText = statusText;
            }
          }
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        totalBytes += value?.byteLength ?? 0;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error('A2A peer event stream exceeded 4 MB.');
        }
        buffer += decoder.decode(value, { stream: !done });
        while (true) {
          const boundary = /\r?\n\r?\n/.exec(buffer);
          if (!boundary) break;
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          consume(frame);
          if (finalEventSeen) break;
        }
        if (buffer.length > MAX_RESPONSE_BYTES) {
          throw new Error('A2A peer sent an event larger than 4 MB.');
        }
        if (done || finalEventSeen) break;
      }
      if (!finalEventSeen && buffer.trim()) consume(buffer);
      if (finalEventSeen) await reader.cancel().catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
    if (!finalState) throw new Error('A2A peer ended its stream without a final task status.');
    if (!['completed', 'input-required'].includes(finalState)) {
      completedA2AResult({
        answer: finalText,
        contextId: finalContextId,
        ...(remoteTaskId ? { taskId: remoteTaskId } : {}),
        state: finalState,
      });
      throw new Error(`A2A peer ended its stream in state "${finalState}".`);
    }
    if (!emittedText && remoteTaskId) {
      const fetched = completedA2AResult(extractAnswerFromA2AResult(
        await postA2AJsonRpc(url, 'tasks/get', { id: remoteTaskId }, options, signal),
      ));
      finalContextId = fetched.contextId;
      finalState = fetched.state;
      emitPiece(fetched.answer);
    }
    if (!emittedText) throw new Error('A2A peer finished its stream with an empty answer.');
    return {
      contextId: finalContextId,
      ...(remoteTaskId ? { taskId: remoteTaskId } : {}),
      state: finalState,
    };
  } catch (error) {
    let cancelAccepted = false;
    const cancelAttempted = Boolean(signal.aborted && remoteTaskId);
    if (cancelAttempted && remoteTaskId) {
      cancelAccepted = await postA2AJsonRpc(
        url,
        'tasks/cancel',
        { id: remoteTaskId },
        options,
        AbortSignal.timeout(5_000),
      ).then(() => true, () => false);
    }
    if (timeout.signal.aborted) {
      throw new Error(`A2A peer did not finish its stream within ${Math.ceil(timeoutMs / 1000)} seconds.`);
    }
    if (options.signal?.aborted) {
      throw new Error(cancelAccepted
        ? 'A2A stream was aborted. The peer accepted the request to cancel its task.'
        : cancelAttempted
          ? 'A2A stream was aborted. FLUJO asked the peer to cancel its task, but the peer refused or did not answer.'
          : 'A2A stream was aborted before a task id was available, so FLUJO could not ask the peer to cancel it.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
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
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(new DOMException('The A2A call timed out.', 'TimeoutError')),
    timeoutMs,
  );
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  let remoteTaskId = input.taskId;
  try {
    let rawResult = await postA2AJsonRpc(
      url,
      'message/send',
      {
        message,
        ...(input.skillId ? { metadata: { skillId: input.skillId } } : {}),
      },
      options,
      signal,
    );
    let pollAttempt = 0;
    while (true) {
      const result = extractAnswerFromA2AResult(rawResult);
      remoteTaskId = result.taskId ?? remoteTaskId;
      if (result.state !== 'submitted' && result.state !== 'working') {
        return completedA2AResult(result);
      }
      if (!remoteTaskId) {
        throw new Error('A2A peer returned unfinished work without a task id to check.');
      }
      pollAttempt += 1;
      await waitForTaskPoll(signal, pollAttempt);
      rawResult = await postA2AJsonRpc(url, 'tasks/get', { id: remoteTaskId }, options, signal);
    }
  } catch (error) {
    let cancelAccepted = false;
    const cancelAttempted = Boolean(signal.aborted && remoteTaskId);
    if (cancelAttempted && remoteTaskId) {
      cancelAccepted = await postA2AJsonRpc(
        url,
        'tasks/cancel',
        { id: remoteTaskId },
        options,
        AbortSignal.timeout(5_000),
      ).then(() => true, () => false);
    }
    if (timeout.signal.aborted) {
      throw new Error(`A2A peer did not finish within ${Math.ceil(timeoutMs / 1000)} seconds. Try again with a longer timeout.`);
    }
    if (options.signal?.aborted) {
      throw new Error(cancelAccepted
        ? 'A2A call was aborted. The peer accepted the request to cancel its task.'
        : cancelAttempted
          ? 'A2A call was aborted. FLUJO asked the peer to cancel its task, but the peer refused or did not answer.'
          : 'A2A call was aborted before a task id was available, so FLUJO could not ask the peer to cancel it.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
