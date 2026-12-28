import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type OpenAI from 'openai';
import { callerToolWaitMs } from '@/backend/services/model/clientTools/clientToolTurns';
import type { OpenFleetStep } from '@/shared/openaiResponses/fleetSteps';
import { isToolCallItem, type ResponseObject } from '@/shared/openaiResponses/wire';
import { createNdjsonParser, encodeNdjsonLine } from '@/shared/utils/ndjson';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { isNotThere, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import type { ExternalChatRequest, ExternalChatTurn } from '../chat/completions/externalChatContinuity';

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
 *
 * A request that a linked machine gave a number is kept from its begin (`ask`), under that number and for as long as
 * its chat: when the line breaks, that machine asks with the number what became of the run.
 */

/** What finds the run of a numbered request again, and what the run did for it. */
export interface KeptAsk {
  askedAt: number;
  /** What the run does for the request stands after this message: the last one it brought, or the last one before it goes on with a run. */
  after?: string;
  /** Where the run's events stood: what it had written before went out with the answer before. */
  fromSeq?: number;
  /** How much of the kept conversation and of its answer the request came with. */
  items: number;
  answered: number;
  /** The tools that machine offered: a run that goes on after a restart still has them. */
  tools?: OpenAI.ChatCompletionTool[];
}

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
  /** The last message of the conversation when this response's answer stopped. */
  lastMessageId?: string;
  ask?: KeptAsk;
}

export const functionsOf = (tools: KeptAsk['tools'] = []): OpenAI.ChatCompletionFunctionTool[] => tools.filter(tool => tool.type === 'function');

/** A call of a tool that machine offered with its request, also under the name a step gave it (callerToolOffers.ts). */
export function isAskersTool(name: string, { tools }: Pick<KeptAsk, 'tools'>, ownTools: Readonly<Record<string, unknown>> = {}): boolean {
  if (ownTools[name]) return false;
  const prefix = /^app\d*_/.exec(name)?.[0];
  return functionsOf(tools).some(({ function: { name: own } }) => name === own || (prefix !== undefined && name === `${prefix}${own}`.slice(0, name.length)));
}

interface UnsavedResponse {
  entry: WaitingResponse;
  stop: AbortController;
  saved: Promise<void>;
}

const FILE_END = '.jsonl.gz';
// The routes that share this module may be separate bundles; they must share one state.
const host = globalThis as typeof globalThis & { __flujoWaitingResponses?: { unsaved: Map<string, UnsavedResponse>; claimed: Set<string>; stopped: Set<string> } };
/**
 * `unsaved`: answers whose file is not written yet, by the path it will get. `claimed`: answers a request is
 * continuing or cancelling right now, by workspace folder and id. `stopped`: the numbers of requests that the machine
 * that asked has stopped, by the same key. The Stop can come before its request, or while the run is made ready.
 */
const { unsaved, claimed, stopped } = host.__flujoWaitingResponses ??= { unsaved: new Map(), claimed: new Set(), stopped: new Set() };

const directory = () => path.join(getWorkspaceDataDir(), 'waiting-responses');
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
const claimKey = (id: string) => path.join(directory(), id);

const nameOf = (expiresAt: number, id: string, conversationId = '') => `${expiresAt}-${digest(id)}-${digest(conversationId)}${FILE_END}`;
const isExpired = (name: string) => !(Number(name.split('-', 1)[0]) > Date.now());
const isResponse = (id: string) => (name: string) => name.split('-')[1] === digest(id);
const isOfConversations = (ids: Iterable<string>) => {
  const digests = new Set([...ids].map(id => `${digest(id)}${FILE_END}`));
  return (name: string) => digests.has(name.split('-')[2]);
};
const isOfConversation = (id: string) => isOfConversations([id]);

async function fileNames(): Promise<string[]> {
  try {
    return await retryTransientFileOperation(() => fs.readdir(directory()), { label: 'waiting-response-list' });
  } catch (error) {
    if (isNotThere(error)) return [];
    throw error;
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
  await pipeline(Readable.from(linesOf(entry)), createGzip(), createWriteStream(temporary, { flush: true }));
  await replaceFileWithRetry(temporary, file, { label: 'waiting-response-replace' });
}

async function unpack(file: string): Promise<WaitingResponse | undefined> {
  const parser = createNdjsonParser<WaitingResponse & { input?: unknown; message?: ExternalChatRequest['messages'][number] }>();
  let entry: WaitingResponse | undefined;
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
}

/** Undefined when it is gone or damaged for good. Throws while the disk does not give it: then nobody may say that it is gone. */
async function readResponse(file: string): Promise<WaitingResponse | undefined> {
  try {
    return await retryTransientFileOperation(() => unpack(file), { label: 'waiting-response-read' });
  } catch (error) {
    if (isNotThere(error)) return undefined;
    if (isStorageError(error)) throw error;
    log.warn('A kept response is damaged; its caller sends the whole conversation again', { error });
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
  const names = await fileNames().catch((error): string[] => {
    log.warn('Could not look for kept responses to remove', { error });
    return [];
  });
  await Promise.all(names.filter(matches).map(async (name) => {
    try {
      await retryTransientFileOperation(() => fs.rm(path.join(directory(), name), { force: true }), { label: 'waiting-response-delete' });
    } catch (error) {
      log.warn('Could not remove a kept response', { error });
    }
  }));
}

const conversationOf = (entry: WaitingResponse): string | undefined => entry.fleet?.conversationId ?? entry.conversationId;
const fileOf = (entry: WaitingResponse, waitMs: number): string =>
  path.join(directory(), nameOf(Date.now() + waitMs, entry.id, conversationOf(entry)));

/** Writes in the background: the answer never waits for the storage, and is kept in memory until the file is there. */
function keep(entry: WaitingResponse, waitMs: number): void {
  const file = fileOf(entry, waitMs);
  const before = unsaved.get(file);
  before?.stop.abort();
  const stop = new AbortController();
  const signal = waitMs === Infinity ? stop.signal : AbortSignal.any([stop.signal, AbortSignal.timeout(waitMs)]);
  const saved = Promise.resolve(before?.saved)
    .then(() => saveUntilStored(() => writeResponse(file, entry), { kind: 'answer', id: entry.id, signal }))
    .catch(error => log.warn('A response that waits for its caller was not stored', { error }))
    .finally(() => { if (unsaved.get(file)?.stop === stop) unsaved.delete(file); });
  unsaved.set(file, { entry, stop, saved });
}

/** Keeps a numbered request before its run begins, so that a crash right after finds it. A full disk gets it later. */
export async function keepAsk(entry: NumberedAsk): Promise<void> {
  try {
    await writeResponse(fileOf(entry, Infinity), entry);
  } catch (error) {
    if (!isStorageError(error)) throw error;
    keep(entry, Infinity);
  }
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
  lastMessageId?: string;
  ask?: KeptAsk;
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
    ...(input.lastMessageId ? { lastMessageId: input.lastMessageId } : {}),
    ...(input.ask ? { ask: input.ask } : {}),
  }, input.ask || (asksApproval && (input.fleet?.conversationId ?? input.conversationId)) ? Infinity : callerToolWaitMs());
  return true;
}

async function keptEntries(matches: (name: string) => boolean): Promise<WaitingResponse[]> {
  const isKept = (name: string) => name.endsWith(FILE_END) && matches(name) && !isExpired(name);
  const files = new Set([
    ...[...unsaved.keys()].filter(file => path.dirname(file) === directory() && isKept(path.basename(file))),
    ...(await fileNames()).filter(isKept).map(name => path.join(directory(), name)),
  ]);
  const entries = await Promise.all([...files].map(async file => unsaved.get(file)?.entry ?? readResponse(file)));
  return entries.filter(entry => entry !== undefined);
}

/** Only the machine that asked for a Fleet run hears of it. */
async function keptFor(id: string, peerId: string | null | undefined): Promise<WaitingResponse | undefined> {
  return (await keptEntries(isResponse(id))).find(entry => entry.id === id && (!entry.fleet || entry.fleet.peerId === peerId));
}

/**
 * The waiting response `id`, when this caller may continue or cancel it: same workspace, and for a Fleet run the
 * same linked machine. Anyone else is told it does not exist, also while another request continues it. The caller
 * ends its claim with `releaseWaitingResponse` or `forgetWaitingResponse`.
 */
export async function claimWaitingResponse(id: string, caller: { peerId?: string | null } = {}): Promise<WaitingResponse | undefined> {
  const entry = await keptFor(id, caller.peerId);
  if (!entry || claimed.has(claimKey(id))) return undefined;
  claimed.add(claimKey(id));
  return entry;
}

export type NumberedAsk = WaitingResponse & { ask: KeptAsk };

const isAsk = (entry: WaitingResponse | undefined): entry is NumberedAsk => entry?.ask !== undefined;

/** The request the linked machine `peerId` gave this number. */
export async function askWithNumber(id: string, peerId: string): Promise<NumberedAsk | undefined> {
  const entry = await keptFor(id, peerId);
  return isAsk(entry) ? entry : undefined;
}

/** The newest request a linked machine can ask after in this conversation. */
export async function askOfConversation(conversationId: string): Promise<KeptAsk | undefined> {
  const asks = (await keptEntries(isOfConversation(conversationId))).filter(isAsk).map(({ ask }) => ask);
  return asks.sort((a, b) => b.askedAt - a.askedAt)[0];
}

/** The machine that gave this number wants nothing of it any more: no run begins with it, and one that begins just now ends. */
export function stopNumber(id: string): void {
  stopped.add(claimKey(id));
}

export const isStoppedNumber = (id: string): boolean => stopped.has(claimKey(id));

/** Nobody asks after the earlier requests of a conversation once this one has its answer. */
export function forgetEarlierAsks(conversationId: string, id: string): Promise<void> {
  return forget(name => isOfConversation(conversationId)(name) && !isResponse(id)(name));
}

/** Leaves the response kept: the continuation failed before its answer started. */
export function releaseWaitingResponse(id: string): void {
  claimed.delete(claimKey(id));
}

export async function forgetWaitingResponse(id: string): Promise<void> {
  await forget(isResponse(id));
  claimed.delete(claimKey(id));
}

/** The chats are gone, so nobody continues what waits in them. */
export function forgetWaitingResponsesOf(conversationIds: Iterable<string>): Promise<void> {
  return forget(isOfConversations(conversationIds));
}

export async function waitingResponsesOfPeer(peerId: string): Promise<WaitingResponse[]> {
  return (await keptEntries(() => true)).filter(entry => entry.fleet?.peerId === peerId);
}

/** The request input as Responses items: a plain string is one message of the person. */
export function inputItemsOf(input: unknown): unknown[] {
  if (typeof input === 'string') return [{ type: 'message', role: 'user', content: input }];
  return Array.isArray(input) ? input : [];
}
