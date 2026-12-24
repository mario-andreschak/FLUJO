import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { callerToolWaitMs } from '@/backend/services/model/clientTools/clientToolTurns';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import { isToolCallItem, type ResponseObject } from '@/shared/openaiResponses/wire';
import { createNdjsonParser, encodeNdjsonLine } from '@/shared/utils/ndjson';
import { saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { resumeExternalChatTurn, type ExternalChatRequest, type ExternalChatTurn } from '../chat/completions/externalChatContinuity';

const log = createLogger('app/v1/responses/waitingResponses');

/**
 * The responses FLUJO keeps so a caller can continue them with `previous_response_id` (#1954): only those that end
 * waiting for the caller, because the model called a tool the caller offered, or because a Fleet run here waits for a
 * person's approval. Nothing else is kept. Each is one packed file, so it outlives a restart and takes no memory; its
 * name says when it ends, which response it is and which chat it belongs to, so no file is opened to tidy up. A kept
 * response is forgotten once the caller's continuation got its answer started, or when the caller cancels it, or with
 * its chat; one that waits for the caller's tools also after the wait a run gives its caller. A continuation that fails before its answer starts leaves the
 * response kept, so the caller can send it again. A caller whose response is gone sends the whole conversation again,
 * which every waiting run can continue from.
 */

export interface WaitingFleetRun {
  /** The linked machine that asked; only it may continue or cancel the response. */
  peerId: string;
  /** The conversation here the run belongs to. */
  conversationId?: string;
  /** Tool steps of the run here still without a result, so the next response can finish them. */
  openSteps: OpenFleetStep[];
}

export interface WaitingResponse {
  id: string;
  model: string;
  /** The whole conversation so far as Responses input items, this response's answer and tool calls included. */
  input: unknown[];
  /** The caller tool calls the response waits for. */
  callIds: string[];
  /** The conversation here a flow run that waits belongs to. */
  conversationId?: string;
  fleet?: WaitingFleetRun;
  /** The chat app's turn this response is part of: when the turn ends, its whole answer is remembered with it. */
  turn?: ExternalChatRequest;
  /** What the turn answered so far, over every response of it. */
  answered: string;
  /** Where this response's answer stopped in the run's events: the continuation's answer starts right after it. */
  resumeSeq?: number;
}

interface UnsavedResponse {
  entry: WaitingResponse;
  stop: AbortController;
  saved: Promise<void>;
}

const FILE_END = '.jsonl.gz';
// The routes that share this module may be separate bundles; they must share one state.
const host = globalThis as typeof globalThis & { __flujoWaitingResponses?: { unsaved: Map<string, UnsavedResponse>; claimed: Set<string> } };
/**
 * `unsaved`: answers whose file is not written yet, by the path it will get. `claimed`: answers a request is
 * continuing or cancelling right now, by workspace folder and id.
 */
const { unsaved, claimed } = host.__flujoWaitingResponses ??= { unsaved: new Map(), claimed: new Set() };

const directory = () => path.join(getWorkspaceDataDir(), 'waiting-responses');
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
const claimKey = (id: string) => path.join(directory(), id);

const nameOf = (expiresAt: number, id: string, conversationId = '') => `${expiresAt}-${digest(id)}-${digest(conversationId)}${FILE_END}`;
const isExpired = (name: string) => !(Number(name.split('-', 1)[0]) > Date.now());
const isResponse = (id: string) => (name: string) => name.split('-')[1] === digest(id);
const isOfConversation = (id: string) => (name: string) => name.split('-')[2]?.startsWith(digest(id)) ?? false;

async function fileNames(): Promise<string[]> {
  try {
    return await retryTransientFileOperation(() => fs.readdir(directory()), { label: 'waiting-response-list' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('Could not look for kept responses', { error });
    return [];
  }
}

/** One line per item, so a long conversation is packed and read piece by piece. */
function* linesOf({ input, turn, ...head }: WaitingResponse): Generator<string> {
  yield encodeNdjsonLine({ ...head, ...(turn ? { turn: { ...turn, messages: [] } } : {}) });
  for (const item of input) yield encodeNdjsonLine({ input: item });
  for (const message of turn?.messages ?? []) yield encodeNdjsonLine({ message });
}

async function writeResponse(file: string, entry: WaitingResponse): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await pipeline(Readable.from(linesOf(entry)), createGzip(), createWriteStream(temporary));
  await replaceFileWithRetry(temporary, file, { label: 'waiting-response-replace' });
}

async function readResponse(file: string): Promise<WaitingResponse | undefined> {
  const parser = createNdjsonParser<WaitingResponse & { input?: unknown; message?: ExternalChatRequest['messages'][number] }>();
  let entry: WaitingResponse | undefined;
  try {
    await pipeline(createReadStream(file), createGunzip(), async (chunks: AsyncIterable<Buffer>) => {
      const decoder = new TextDecoder();
      for await (const chunk of chunks) {
        for (const line of parser.push(decoder.decode(chunk, { stream: true }))) {
          if (!entry) entry = { ...line, input: [] };
          else if ('message' in line) entry.turn?.messages.push(line.message!);
          else entry.input.push(line.input);
        }
      }
    });
    return entry;
  } catch (error) {
    log.warn('Could not read a kept response; its caller sends the whole conversation again', { error });
    return undefined;
  }
}

/** Never throws: what cannot be removed now goes when its time is over. */
async function forget(matches: (name: string) => boolean): Promise<void> {
  await Promise.all([...unsaved].map(async ([file, { stop, saved }]) => {
    if (path.dirname(file) !== directory() || !matches(path.basename(file))) return;
    stop.abort();
    await saved;
  }));
  await Promise.all((await fileNames()).filter(matches).map(async (name) => {
    try {
      await retryTransientFileOperation(() => fs.rm(path.join(directory(), name), { force: true }), { label: 'waiting-response-delete' });
    } catch (error) {
      log.warn('Could not remove a kept response', { error });
    }
  }));
}

/** Writes in the background: the answer never waits for the storage, and is kept in memory until the file is there. */
function keep(entry: WaitingResponse, asksApproval: boolean): void {
  const conversationId = entry.fleet?.conversationId ?? entry.conversationId;
  const waitMs = asksApproval && conversationId ? Infinity : callerToolWaitMs();
  const file = path.join(directory(), nameOf(Date.now() + waitMs, entry.id, conversationId));
  const stop = new AbortController();
  const signal = waitMs === Infinity ? stop.signal : AbortSignal.any([stop.signal, AbortSignal.timeout(waitMs)]);
  const saved = saveUntilStored(() => writeResponse(file, entry), { kind: 'answer', id: entry.id, signal })
    .catch(error => log.warn('A response that waits for its caller was not stored', { error }))
    .finally(() => { unsaved.delete(file); });
  unsaved.set(file, { entry, stop, saved });
}

/** Output items a later request sends back as history: the answer and the caller's tool calls, not this machine's steps. */
function historyItemsOf(response: ResponseObject): unknown[] {
  return response.output.filter(item => item.type === 'message' || isToolCallItem(item));
}

/** The text a response answered. */
export function answeredText(response: ResponseObject): string {
  return response.output.flatMap(item => (item.type === 'message' ? item.content.map(part => part.text) : [])).join('');
}

/** Keeps a response that ended waiting for its caller; any other response is not kept. */
export function rememberWaitingResponse(input: {
  response: ResponseObject;
  requestInput: readonly unknown[];
  conversationId?: string;
  fleet?: WaitingFleetRun;
  turn?: ExternalChatTurn;
  answeredBefore?: string;
  resumeSeq?: number;
}): boolean {
  const { response } = input;
  const callIds = response.output.flatMap(item => (isToolCallItem(item) ? [item.call_id] : []));
  const asksApproval = Boolean(input.fleet) && response.output.some(item => item.type === 'mcp_approval_request');
  if (response.status !== 'completed' || (!callIds.length && !asksApproval)) return false;
  void forget(isExpired);
  keep({
    id: response.id,
    model: response.model,
    input: [...input.requestInput, ...historyItemsOf(response)],
    callIds,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.fleet ? { fleet: input.fleet } : {}),
    ...(input.turn ? { turn: input.turn.request } : {}),
    answered: (input.answeredBefore ?? '') + answeredText(response),
    ...(input.resumeSeq !== undefined ? { resumeSeq: input.resumeSeq } : {}),
  }, asksApproval);
  return true;
}

/**
 * The waiting response `id`, when this caller may continue or cancel it: same workspace, and for a Fleet run the
 * same linked machine. Anyone else is told it does not exist, also while another request continues it. The caller
 * ends its claim with `releaseWaitingResponse` or `forgetWaitingResponse`.
 */
export async function claimWaitingResponse(id: string, caller: { peerId?: string | null } = {}): Promise<WaitingResponse | undefined> {
  const matches = (name: string) => name.endsWith(FILE_END) && isResponse(id)(name) && !isExpired(name);
  const file = [...unsaved.keys()].find(candidate => path.dirname(candidate) === directory() && matches(path.basename(candidate)))
    ?? (await fileNames()).filter(matches).map(name => path.join(directory(), name))[0];
  const entry = file && (unsaved.get(file)?.entry ?? await readResponse(file));
  if (!entry || entry.id !== id || claimed.has(claimKey(id))) return undefined;
  if (entry.fleet && entry.fleet.peerId !== caller.peerId) return undefined;
  claimed.add(claimKey(id));
  return entry;
}

/** Leaves the response kept: the continuation failed before its answer started. */
export function releaseWaitingResponse(id: string): void {
  claimed.delete(claimKey(id));
}

export async function forgetWaitingResponse(id: string): Promise<void> {
  await forget(isResponse(id));
  claimed.delete(claimKey(id));
}

/** The chat is gone, so nobody continues what waits in it. */
export function forgetWaitingResponsesOf(conversationId: string): Promise<void> {
  return forget(isOfConversation(conversationId));
}

/**
 * The chat app's turn a continued response is part of, for the run that continues it: when the run ends, the whole
 * answer of the turn is remembered, so the app's next message finds the conversation.
 */
export function continuedTurn(waiting: WaitingResponse): ExternalChatTurn | undefined {
  if (!waiting.turn) return undefined;
  const turn = resumeExternalChatTurn(waiting.turn);
  return { ...turn, remember: (reply, conversationId, lastMessageId) => turn.remember(waiting.answered + reply, conversationId, lastMessageId) };
}

/** The request input as Responses items: a plain string is one message of the person. */
export function inputItemsOf(input: unknown): unknown[] {
  if (typeof input === 'string') return [{ type: 'message', role: 'user', content: input }];
  return Array.isArray(input) ? input : [];
}
