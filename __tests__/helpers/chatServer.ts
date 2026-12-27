import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SharedState } from '@/backend/execution/flow/types';

/**
 * The chats of a FLUJO on a real folder. `startServer()` begins with an empty
 * memory, like a server after a crash: only what is on disk is known.
 */
const flow = '@/backend/execution/flow';
/** Each part is loaded when the test first uses it: deleting alone brings the whole engine with it. */
const parts = {
  get index() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationIndex')>(`${flow}/conversationIndex`); },
  get list() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationList')>(`${flow}/conversationList`); },
  get marks() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationMarks')>(`${flow}/conversationMarks`); },
  get teams() { return jest.requireActual<typeof import('@/backend/execution/flow/teamsOfChats')>(`${flow}/teamsOfChats`); },
  get trash() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationTrash')>(`${flow}/conversationTrash`); },
  get deletion() { return jest.requireActual<typeof import('@/backend/execution/flow/deleteConversations')>(`${flow}/deleteConversations`); },
  get summaries() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationSummaryStore')>(`${flow}/conversationSummaryStore`); },
  get states() { return jest.requireActual<typeof import('@/backend/execution/flow/conversationStateRegistry')>(`${flow}/conversationStateRegistry`); },
  get indexes() { return jest.requireActual<typeof import('@/utils/storage/folderIndex')>('@/utils/storage/folderIndex'); },
  get bus() { return jest.requireActual<typeof import('@/backend/execution/flow/engine/ExecutionEventBus')>(`${flow}/engine/ExecutionEventBus`).executionEventBus; },
};
export type ChatServer = typeof parts;

let root: string | undefined;
const before = process.env.FLUJO_DATA_DIR;

export async function newChatFolder(): Promise<void> {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-chats-'));
  process.env.FLUJO_DATA_DIR = root;
  await fs.mkdir(inDb(), { recursive: true });
}

const trashes = () => [...(globalThis as {
  __flujoConversationTrash?: Map<string, Promise<{ moving?: Promise<void>; waiting: Set<unknown>; timer?: NodeJS.Timeout }>>;
}).__flujoConversationTrash?.values() ?? []];

/** The files of deleted chats follow behind. Left alone they would move in the folder of the next test. */
async function deletedChatsMoved(): Promise<void> {
  for (const trash of trashes()) await (await trash).moving;
}

export async function removeChatFolder(): Promise<void> {
  await deletedChatsMoved();
  stopServer();
  if (before === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = before;
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
}

function stopServer(): void {
  const memory = globalThis as unknown as Record<string, unknown>;
  for (const index of (memory.__flujoUnsavedIndexes as Set<{ saveTimer?: NodeJS.Timeout }> | undefined) ?? []) {
    clearTimeout(index.saveTimer);
  }
  // What did not move is tried again a minute later: by then the next test is at work in another folder.
  for (const opening of trashes()) void opening.then(({ waiting, timer }) => { waiting.clear(); clearTimeout(timer); }, () => undefined);
  for (const name of Object.keys(memory).filter(name => /^__flujo(?!_workspace)/i.test(name))) {
    // Node carries every store that was used once along with every later promise, until it is switched off.
    if (memory[name] instanceof AsyncLocalStorage) memory[name].disable();
    delete memory[name];
  }
  jest.resetModules();
}

export function startServer(): ChatServer {
  stopServer();
  return parts;
}

export const inDb = (...parts: string[]) => path.join(root!, 'workspaces', 'default-workspace', 'db', ...parts);

export function chatState(id: string, state: Partial<SharedState> = {}): SharedState {
  return {
    conversationId: id, title: `Chat ${id}`, flowId: 'agent', status: 'completed', messages: [],
    createdAt: 1_000, updatedAt: 2_000, ...state,
  } as SharedState;
}

/** A chat file that FLUJO did not write itself. */
export async function putChatFile(id: string, state: Partial<SharedState> = {}): Promise<void> {
  await fs.mkdir(inDb('conversations'), { recursive: true });
  await fs.writeFile(inDb('conversations', `${id}.json`), JSON.stringify(chatState(id, state)));
}

/** What a run does at its end or at a step: the chat file, then the list. */
export async function saveChat(server: ChatServer, id: string, state: Partial<SharedState> = {}): Promise<void> {
  await putChatFile(id, state);
  await server.summaries.persistConversationSummary(id, chatState(id, state));
}

export const exists = (file: string) => fs.stat(file).then(() => true, () => false);
