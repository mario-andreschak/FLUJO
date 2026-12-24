import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ModelDispatchOutcome, ModelTurnIndexEntry, ModelTurnMediaDescriptor, ModelTurnSnapshot } from '@/shared/types/modelTurn';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { runInWriteChain } from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import { commitFlowDurableMutation, type FlowDurableMutationContext } from './executionAuthority';
import type { FinalOutcome } from './modelTurnFrames';
import { decoded, oldOutcome, oldTurnText, openOldTurn } from './modelTurnOldFiles';
import { mediaFile, writeRequest, type ArchivedRequest } from './modelTurnRequest';
import { inChunks } from './modelTurnSnapshotChunks';
import { forgetTurns, ModelTurnStore, openArchiveFile } from './modelTurnStore';
import { readText } from './modelTurnText';

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

let archiveDirOverride: string | undefined;

export const modelTurnsDirectory = (workspace?: string): string =>
  archiveDirOverride ?? path.join(getWorkspaceDataDir(workspace), 'db', 'model-turns');

export function _setModelTurnArchiveDirForTests(dir: string | undefined): string | undefined {
  const previous = archiveDirOverride;
  archiveDirOverride = dir;
  return previous;
}

function directoryOf(conversationId: string, workspace?: string): string {
  if (!SAFE_ID.test(conversationId)) throw new Error('Unsafe conversation id');
  return path.join(modelTurnsDirectory(workspace), conversationId);
}

const host = globalThis as typeof globalThis & { __flujoModelTurnsUntilChange?: Map<string, AbortController> };
const endedByChanges = host.__flujoModelTurnsUntilChange ??= new Map();
const chatKey = (conversationId: string): string => workspaceCacheKey('model-turns', conversationId);

/** Whatever changes the archive of a chat, or moves it, waits here for what came before. */
export function inModelTurnQueue<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
  endedByChanges.get(chatKey(conversationId))?.abort();
  return runInWriteChain(`model-turns/${conversationId}`, task);
}

/** For long work outside the queue that a change of the chat makes useless: it ends then, without a result. */
export async function untilChatChanges<T>(conversationId: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const key = chatKey(conversationId), change = new AbortController();
  endedByChanges.set(key, change);
  try {
    return await work(change.signal);
  } catch (error) {
    if (change.signal.aborted) return undefined;
    throw error;
  } finally {
    endedByChanges.delete(key);
  }
}

function change<T>(conversationId: string, context: FlowDurableMutationContext | undefined, task: () => Promise<T>): Promise<T> {
  return withWorkspaceMutation(() => commitFlowDurableMutation(context ?? {}, () => inModelTurnQueue(conversationId, task)));
}

export interface ArchiveModelDispatchInput extends ArchivedRequest {
  /** Given by whoever has to find this request again after a crash. No other request may have it. */
  id?: string;
  durableContext?: FlowDurableMutationContext;
  conversationId: string;
  runId?: string;
  nodeId: string;
  nodeName?: string;
  modelId: string;
  modelName: string;
  adapter: string;
  operation: string;
  attempt: number;
}

export function archiveModelDispatch(input: ArchiveModelDispatchInput): Promise<ModelTurnIndexEntry> {
  const { conversationId } = input;
  return change(conversationId, input.durableContext, async () => {
    const directory = directoryOf(conversationId);
    const id = input.id ?? randomUUID();
    if (!SAFE_ID.test(id)) throw new Error('Unsafe dispatch id');
    await fs.mkdir(directory, { recursive: true });
    const store = await ModelTurnStore.open(directory, 'write');
    try {
      if (input.id && await holds(store, directory, id)) {
        throw new Error('Native dispatch archive already exists; query the original invocation.');
      }
      const { fields, media } = await writeRequest(store, directory, input);
      const entry: ModelTurnIndexEntry = {
        id,
        conversationId,
        runId: input.runId,
        node: { nodeId: input.nodeId, nodeName: input.nodeName },
        modelId: input.modelId,
        modelName: input.modelName,
        adapter: input.adapter,
        operation: input.operation,
        timestamp: Date.now(),
        outcome: 'running',
        attempt: input.attempt,
        inputMode: input.modelInput?.inputMode,
        canonicalMessageCount: input.canonicalMessages.length,
        wireMessageCount: input.genericWire.length,
        mediaCount: media,
        archiveVersion: 3,
      };
      await store.save({ turns: [{ entry: { ...entry }, fields }] });
      return entry;
    } finally {
      await store.close();
    }
  });
}

async function holds(store: ModelTurnStore, directory: string, id: string): Promise<boolean> {
  if (store.turns.has(id)) return true;
  for (const file of [`${id}.v2.json.gz`, `${id}.json.gz`]) {
    if (await fs.access(path.join(directory, file)).then(() => true, () => false)) return true;
  }
  return false;
}

export function updateModelDispatchOutcome(
  conversationId: string,
  dispatchId: string,
  outcome: FinalOutcome,
  durableContext?: FlowDurableMutationContext,
): Promise<void> {
  return change(conversationId, durableContext, async () => {
    const directory = directoryOf(conversationId);
    const store = await ModelTurnStore.open(directory, 'write');
    try {
      if (!SAFE_ID.test(dispatchId) || !await holds(store, directory, dispatchId)) throw new Error('This request was never archived.');
      if (store.outcomes.get(dispatchId) !== outcome) await store.save({ outcomes: [[dispatchId, outcome]] });
    } finally {
      await store.close();
    }
  });
}

/** The JSON of one archived request in parts, or nothing when there is none. The files are open only while it is read. */
async function* textOfTurn(conversationId: string, id: string, workspace?: string): AsyncGenerator<string> {
  if (!SAFE_ID.test(id)) return;
  const directory = directoryOf(conversationId, workspace);
  const store = await ModelTurnStore.open(directory);
  try {
    const turn = store.turns.get(id), known: ModelDispatchOutcome | undefined = store.outcomes.get(id);
    if (turn?.fields) {
      yield `{"version":3,"entry":${JSON.stringify({ ...turn.entry, outcome: known ?? turn.entry.outcome })}`;
      for (const [name, tree] of Object.entries(turn.fields)) {
        yield `,${JSON.stringify(name)}:`;
        yield* readText(store, tree);
      }
      yield '}';
      return;
    }
    const outcome = known ?? await oldOutcome(directory, conversationId, id);
    const old = turn?.text ? readText(store, turn.text) : await openOldTurn(directory, id).then(bytes => bytes && decoded(bytes));
    if (old) yield* oldTurnText(old, conversationId, id, outcome);
  } finally {
    await store.close();
  }
}

/** Nothing is held in memory but what is on its way. What cannot be read at all fails before the answer begins. */
async function streamOf(parts: AsyncIterable<string | Uint8Array>, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | undefined> {
  const source = parts[Symbol.asyncIterator](), encoder = new TextEncoder();
  const stop = async () => { await source.return?.(); };
  let next = await source.next();
  if (next.done) return undefined;
  if (signal?.aborted) {
    await stop();
    throw signal.reason;
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener('abort', () => {
        controller.error(signal.reason);
        void stop();
      }, { once: true });
    },
    async pull(controller) {
      if (next.done) {
        controller.close();
        return;
      }
      controller.enqueue(typeof next.value === 'string' ? encoder.encode(next.value) : next.value);
      next = await source.next();
    },
    cancel: stop,
  });
}

export function readModelTurnSnapshotResponse(
  conversationId: string, dispatchId: string, signal?: AbortSignal, framed = false,
): Promise<ReadableStream<Uint8Array> | undefined> {
  const text = textOfTurn(conversationId, dispatchId);
  return streamOf(framed ? inChunks(text) : text, signal);
}

export async function readModelTurnSnapshot(
  conversationId: string, dispatchId: string, signal?: AbortSignal, workspace?: string,
): Promise<ModelTurnSnapshot | undefined> {
  let text = '';
  for await (const part of textOfTurn(conversationId, dispatchId, workspace)) {
    signal?.throwIfAborted();
    text += part;
  }
  return text ? JSON.parse(text) as ModelTurnSnapshot : undefined;
}

async function mediaOfTurn(conversationId: string, dispatchId: string): Promise<ModelTurnMediaDescriptor[] | undefined> {
  const store = await ModelTurnStore.open(directoryOf(conversationId));
  try {
    const tree = store.turns.get(dispatchId)?.fields?.media;
    if (!tree) return undefined;
    let text = '';
    for await (const part of readText(store, tree)) text += part;
    return JSON.parse(text);
  } finally {
    await store.close();
  }
}

export async function readModelTurnMedia(
  conversationId: string, dispatchId: string, mediaId: string, signal?: AbortSignal,
): Promise<{ descriptor: ModelTurnMediaDescriptor; bytes?: ReadableStream<Uint8Array>; byteLength: number } | undefined> {
  const media = await mediaOfTurn(conversationId, dispatchId) ?? (await readModelTurnSnapshot(conversationId, dispatchId, signal))?.media;
  const descriptor = media?.find(({ id }) => id === mediaId);
  if (!descriptor || !/^[a-f0-9]{64}$/.test(descriptor.sha256)) return undefined;
  const file = await openArchiveFile(mediaFile(directoryOf(conversationId), descriptor.sha256));
  if (!file) return undefined;
  const { size: byteLength } = await file.stat();
  return { descriptor, bytes: await streamOf(file.createReadStream(), signal), byteLength };
}

export function deleteModelTurnArchive(conversationId: string): Promise<void> {
  return inModelTurnQueue(conversationId, async () => {
    const directory = directoryOf(conversationId);
    forgetTurns(directory);
    await fs.rm(directory, { recursive: true, force: true });
  });
}
