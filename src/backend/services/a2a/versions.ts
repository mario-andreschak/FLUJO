import type { A2AAgentCard, A2AFile, A2APart, A2ATaskState } from '@/shared/types/a2a';

/**
 * The versions of the A2A protocol FLUJO speaks. Everything in FLUJO has the shape of 0.3; this file turns it into what
 * goes over the line in 1.0, and back.
 */
export type A2AVersion = '0.3' | '1.0';

export const A2A_VERSION_HEADER = 'a2a-version';
export const VERSION_NOT_SUPPORTED = -32009;

export function spokenVersion(version: unknown): A2AVersion | undefined {
  const written = String(version);
  if (/^0\.3(\.|$)/.test(written)) return '0.3';
  return /^1(\.0)?(\.\d+)?$/.test(written) ? '1.0' : undefined;
}

export function versionOf(card: Pick<A2AAgentCard, 'protocolVersion'>): A2AVersion {
  return spokenVersion(card.protocolVersion) ?? '0.3';
}

const METHODS = {
  'message/send': 'SendMessage',
  'message/stream': 'SendStreamingMessage',
  'tasks/get': 'GetTask',
  'tasks/cancel': 'CancelTask',
  'tasks/resubscribe': 'SubscribeToTask',
  'agent/getAuthenticatedExtendedCard': 'GetExtendedAgentCard',
} as const;
export type A2AMethod = keyof typeof METHODS;

/** The method of 0.3 that a method of 1.0 stands for. */
export function methodOfNewer(name: string): A2AMethod | undefined {
  return (Object.keys(METHODS) as A2AMethod[]).find((method) => METHODS[method] === name);
}

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);

function partToNewer(part: A2APart): Json {
  const metadata = part.metadata ? { metadata: part.metadata } : {};
  if (part.kind === 'text') return { text: part.text, ...metadata };
  if (part.kind === 'data') return { data: part.data, ...metadata };
  const { bytes, uri, name, mimeType } = part.file;
  return { ...(bytes === undefined ? { url: uri } : { raw: bytes }), ...(name ? { filename: name } : {}), ...(mimeType ? { mediaType: mimeType } : {}), ...metadata };
}

function partFromNewer({ text, raw, url, data, filename, mediaType, metadata }: Json): Json {
  const extra = isJson(metadata) ? { metadata } : {};
  if (typeof text === 'string') return { kind: 'text', text, ...extra };
  if (data !== undefined) return { kind: 'data', data, ...extra };
  return { kind: 'file', file: { name: filename, mimeType: mediaType, bytes: raw, uri: url }, ...extra };
}

const stateToNewer = (state: unknown) => (state === 'unknown' ? 'TASK_STATE_UNSPECIFIED' : `TASK_STATE_${String(state).toUpperCase().replaceAll('-', '_')}`);

function stateFromNewer(state: unknown): A2ATaskState {
  const name = String(state).replace(/^TASK_STATE_/, '').toLowerCase().replaceAll('_', '-');
  return (name === 'unspecified' || name === 'undefined' ? 'unknown' : name) as A2ATaskState;
}

function messageToNewer({ kind: _kind, role, parts, ...rest }: Json): Json {
  return { ...rest, role: role === 'agent' ? 'ROLE_AGENT' : 'ROLE_USER', parts: (parts as A2APart[]).map(partToNewer) };
}

function messageFromNewer({ role, parts, ...rest }: Json): Json {
  return { ...rest, kind: 'message', role: role === 'ROLE_AGENT' ? 'agent' : role === 'ROLE_USER' ? 'user' : role, parts: list(parts).map(partFromNewer) };
}

function statusToNewer({ state, message, ...rest }: Json): Json {
  return { ...rest, state: stateToNewer(state), ...(isJson(message) ? { message: messageToNewer(message) } : {}) };
}

function statusFromNewer(status: unknown): Json {
  const { state, message, ...rest } = isJson(status) ? status : {};
  return { ...rest, state: stateFromNewer(state), ...(isJson(message) ? { message: messageFromNewer(message) } : {}) };
}

const artifactToNewer = (artifact: Json): Json => ({ ...artifact, parts: (artifact.parts as A2APart[]).map(partToNewer) });
const artifactFromNewer = (artifact: Json): Json => ({ ...artifact, parts: list(artifact.parts).map(partFromNewer) });

function taskToNewer({ kind: _kind, status, artifacts, history, ...rest }: Json): Json {
  return {
    ...rest,
    status: statusToNewer(status as Json),
    ...(artifacts ? { artifacts: list(artifacts).map(artifactToNewer) } : {}),
    ...(history ? { history: list(history).map(messageToNewer) } : {}),
  };
}

function taskFromNewer({ status, artifacts, history, ...rest }: Json): Json {
  return {
    ...rest,
    kind: 'task',
    status: statusFromNewer(status),
    ...(artifacts ? { artifacts: list(artifacts).map(artifactFromNewer) } : {}),
    ...(history ? { history: list(history).map(messageFromNewer) } : {}),
  };
}

const GOES_ON = new Set<unknown>(['submitted', 'working']);

/** What an agent that speaks 1.0 answered or reported, as FLUJO reads it. */
export function answerFromNewer(answer: unknown): unknown {
  if (!isJson(answer)) return answer;
  const { task, message, statusUpdate, artifactUpdate } = answer;
  if (isJson(task)) return taskFromNewer(task);
  if (isJson(message)) return messageFromNewer(message);
  if (isJson(statusUpdate)) {
    const status = statusFromNewer(statusUpdate.status);
    return { ...statusUpdate, kind: 'status-update', status, final: !GOES_ON.has(status.state) };
  }
  if (isJson(artifactUpdate)) {
    return { ...artifactUpdate, kind: 'artifact-update', artifact: artifactFromNewer(isJson(artifactUpdate.artifact) ? artifactUpdate.artifact : {}) };
  }
  return isJson(answer.status) ? taskFromNewer(answer) : answer;
}

/** What FLUJO answers or reports to a caller that speaks 1.0. */
export function answerToNewer(method: A2AMethod, answer: unknown): unknown {
  if (!isJson(answer)) return answer;
  const { kind, ...rest } = answer;
  if (kind === 'status-update') {
    const { final: _final, status, ...update } = rest;
    return { statusUpdate: { ...update, status: statusToNewer(status as Json) } };
  }
  if (kind === 'artifact-update') return { artifactUpdate: { ...rest, artifact: artifactToNewer(rest.artifact as Json) } };
  if (kind !== 'task') return answer;
  return method === 'tasks/get' || method === 'tasks/cancel' ? taskToNewer(rest) : { task: taskToNewer(rest) };
}

/** A request of FLUJO to an agent, as the agent's version of the protocol wants it. */
export function requestFor(version: A2AVersion, method: A2AMethod, params: Json, tenant?: string): { method: string; params: Json } {
  if (version === '0.3') return { method, params };
  const { message, configuration, ...rest } = params;
  return {
    method: METHODS[method],
    params: {
      ...rest,
      ...(tenant ? { tenant } : {}),
      ...(isJson(message) ? { message: messageToNewer(message) } : {}),
      ...(isJson(configuration) ? { configuration: { returnImmediately: configuration.blocking === false } } : {}),
    },
  };
}

/** The parameters of a caller that speaks 1.0, as FLUJO reads them. */
export function paramsFromNewer(params: Json | undefined): Json | undefined {
  if (!params) return undefined;
  const { message, configuration, ...rest } = params;
  return {
    ...rest,
    ...(isJson(message) ? { message: messageFromNewer(message) } : {}),
    ...(isJson(configuration) ? { configuration: { ...configuration, blocking: configuration.returnImmediately !== true } } : {}),
  };
}

const KIND_OF_FILE = /^(text|image|audio|video)$/;

/** Whether an agent whose card names these kinds of input takes a file. Older cards write "image" or "file" instead of a MIME type. */
export function takesFile(modes: readonly string[], { mimeType }: Pick<A2AFile, 'mimeType'>): boolean {
  const wanted = (mimeType ?? '').toLowerCase().split(';')[0];
  const [group] = wanted.split('/');
  return modes.some((mode) => {
    const taken = mode.trim().toLowerCase().split(';')[0];
    if (taken === '*' || taken === '*/*' || taken === 'file') return true;
    if (KIND_OF_FILE.test(taken) || taken.endsWith('/*')) return taken.split('/')[0] === group;
    return taken === wanted || (wanted.endsWith('/*') && taken.startsWith(`${group}/`));
  });
}
