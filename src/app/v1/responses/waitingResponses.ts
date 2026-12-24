import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { LIVE_APPROVAL_WAIT_MS } from '@/backend/execution/flow/toolApprovalGate';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import type { ResponseObject } from '@/shared/openaiResponses/wire';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getCurrentWorkspace, getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import {
  restoreExternalChatTurn,
  type ExternalChatTurn,
  type ExternalChatTurnState,
} from '../chat/completions/externalChatContinuity';

export interface WaitingFleetRun {
  peerId: string;
  conversationId?: string;
  openSteps: OpenFleetStep[];
}

export interface WaitingResponse {
  id: string;
  workspace: string;
  model: string;
  input: unknown[];
  callIds: string[];
  conversationId?: string;
  fleet?: WaitingFleetRun;
  turn?: ExternalChatTurnState;
  answered: string;
  resumeSeq?: number;
  expiresAt: number;
}

interface PackedWaitingResponse {
  metadata: Omit<WaitingResponse, 'input'>;
  input: unknown[];
}

const claimed = new Set<string>();
const swept = new Set<string>();
const directory = () => path.join(getWorkspaceDataDir(), 'waiting-responses');
const scoped = (id: string) => workspaceCacheKey('waiting-response', id);
const fileName = (id: string) => `${createHash('sha256').update(id).digest('hex')}.json.gz`;
const filePath = (id: string) => path.join(directory(), fileName(id));

async function* packed(entry: WaitingResponse): AsyncGenerator<string> {
  const { input, ...metadata } = entry;
  yield `{"metadata":${JSON.stringify(metadata)},"input":[`;
  for (let index = 0; index < input.length; index += 1) {
    if (index) yield ',';
    yield JSON.stringify(input[index]);
  }
  yield ']}';
}

async function writeWaitingResponse(entry: WaitingResponse): Promise<void> {
  await fs.mkdir(directory(), { recursive: true });
  const temporary = path.join(directory(), `.${fileName(entry.id)}.${randomUUID()}.tmp`);
  try {
    await pipeline(Readable.from(packed(entry)), createGzip(), createWriteStream(temporary, { flags: 'wx' }));
    await replaceFileWithRetry(temporary, filePath(entry.id), { label: 'waiting-response-replace' });
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readWaitingResponse(file: string): Promise<WaitingResponse | undefined> {
  try {
    await fs.access(file);
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    });
    await pipeline(createReadStream(file), createGunzip(), sink);
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as PackedWaitingResponse;
    if (!parsed?.metadata || !Array.isArray(parsed.input)) return undefined;
    return { ...parsed.metadata, input: parsed.input };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function removeFile(file: string): Promise<void> {
  await retryTransientFileOperation(() => fs.rm(file, { force: true }), { label: 'waiting-response-delete' });
}

async function sweepExpired(now: number): Promise<void> {
  const key = workspaceCacheKey('waiting-response-sweep');
  if (swept.has(key)) return;
  swept.add(key);
  let names: string[];
  try {
    names = await fs.readdir(directory());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    swept.delete(key);
    throw error;
  }
  await Promise.all(names.filter(name => name.endsWith('.json.gz')).map(async (name) => {
    const file = path.join(directory(), name);
    const entry = await readWaitingResponse(file);
    if (!entry || entry.expiresAt <= now) await removeFile(file);
  }));
}

function historyItemsOf(response: ResponseObject): unknown[] {
  return response.output.filter(item => item.type === 'message' || item.type === 'function_call' || item.type === 'custom_tool_call');
}

export function answeredText(response: ResponseObject): string {
  return response.output.flatMap(item => (item.type === 'message' ? item.content.map(part => part.text) : [])).join('');
}

export async function rememberWaitingResponse(input: {
  response: ResponseObject;
  requestInput: readonly unknown[];
  conversationId?: string;
  fleet?: WaitingFleetRun;
  turn?: ExternalChatTurn;
  answeredBefore?: string;
  resumeSeq?: number;
}): Promise<boolean> {
  const { response } = input;
  const callIds = response.output.flatMap(item => (item.type === 'function_call' || item.type === 'custom_tool_call' ? [item.call_id] : []));
  const asksApproval = Boolean(input.fleet) && response.output.some(item => item.type === 'mcp_approval_request');
  if (response.status !== 'completed' || (!callIds.length && !asksApproval)) return false;
  const now = Date.now();
  await sweepExpired(now);
  await writeWaitingResponse({
    id: response.id,
    workspace: getCurrentWorkspace(),
    model: response.model,
    input: [...input.requestInput, ...historyItemsOf(response)],
    callIds,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.fleet ? { fleet: input.fleet } : {}),
    ...(input.turn ? { turn: input.turn.state } : {}),
    answered: (input.answeredBefore ?? '') + answeredText(response),
    ...(input.resumeSeq !== undefined ? { resumeSeq: input.resumeSeq } : {}),
    expiresAt: now + LIVE_APPROVAL_WAIT_MS,
  });
  return true;
}

export async function findWaitingResponse(id: string, caller: { peerId?: string | null } = {}): Promise<WaitingResponse | undefined> {
  const key = scoped(id);
  if (claimed.has(key)) return undefined;
  claimed.add(key);
  try {
    const entry = await readWaitingResponse(filePath(id));
    if (!entry || entry.workspace !== getCurrentWorkspace()) {
      claimed.delete(key);
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      await removeFile(filePath(id));
      claimed.delete(key);
      return undefined;
    }
    if (entry.fleet && entry.fleet.peerId !== caller.peerId) {
      claimed.delete(key);
      return undefined;
    }
    return entry;
  } catch (error) {
    claimed.delete(key);
    throw error;
  }
}

export async function restoreWaitingResponse(entry: WaitingResponse): Promise<void> {
  claimed.delete(scoped(entry.id));
  if (entry.expiresAt <= Date.now()) {
    await removeFile(filePath(entry.id));
    return;
  }
  await writeWaitingResponse(entry);
}

export async function forgetWaitingResponse(id: string): Promise<void> {
  claimed.delete(scoped(id));
  await removeFile(filePath(id));
}

export async function forgetWaitingResponsesForConversation(conversationId: string): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(directory());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await Promise.all(names.filter(name => name.endsWith('.json.gz')).map(async (name) => {
    const file = path.join(directory(), name);
    const entry = await readWaitingResponse(file);
    if (entry?.conversationId === conversationId || entry?.fleet?.conversationId === conversationId) {
      claimed.delete(scoped(entry.id));
      await removeFile(file);
    }
  }));
}

export function continuedTurn(waiting: WaitingResponse): ExternalChatTurn | undefined {
  if (!waiting.turn) return undefined;
  const turn = restoreExternalChatTurn(waiting.turn);
  return { ...turn, remember: (reply, conversationId, lastMessageId) => turn.remember(waiting.answered + reply, conversationId, lastMessageId) };
}

export function inputItemsOf(input: unknown): unknown[] {
  if (typeof input === 'string') return [{ type: 'message', role: 'user', content: input }];
  return Array.isArray(input) ? input : [];
}

export function _resetWaitingResponsesForTests(): void {
  claimed.clear();
  swept.clear();
}
