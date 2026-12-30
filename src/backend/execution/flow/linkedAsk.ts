// What a step has asked a linked machine and has no whole answer to yet. It is saved with the chat, so after a restart
// FLUJO asks that machine what became of it, and nothing is done twice (docs/features/fleet.md).
import { tryAgainMs } from '@/backend/services/a2a/client';
import { waitForMachine } from '@/backend/services/fleet/askUntilEnded';
import { fleetFetch } from '@/backend/services/fleet/client';
import { endsByItself, problemFrom } from '@/backend/services/fleet/errors';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { deleteCollectionItem, listCollectionItems, saveCollectionItem } from '@/utils/storage/backend';
import { workspaceCacheKey } from '@/utils/workspace';
import { saveWhileAnswering } from './saveChatLater';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/linkedAsk');

export interface LinkedAsk {
  /** The number of the request on that machine. */
  id: string;
  /** The request it goes on with. That machine knows it until this one has begun. */
  previous?: string;
  machineId: string;
  modelId: string;
  nodeId: string;
  /** The last message before the step asked. */
  after?: string;
  /** That machine keeps the run and tells later what became of it. */
  isKept?: true;
  /** The hand-offs the run asked for so far. The flow follows them with the whole answer. */
  handoffs?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

/** A call of `fleet_ask` that can be made once more after a restart, and nothing is done twice. */
export interface LinkedCall {
  machineId: string;
  /** The agent, AI or app it calls, by the name that machine calls it. */
  callAs: string;
  /** The number of its request. That machine keeps the work. Missing when only an AI answers there, which changes nothing. */
  id?: string;
  /** The app there, when this call uses one of that machine's apps. */
  server?: string;
  /** The tool of that app. */
  tool?: string;
}

const beginsSomethingNew = ({ role, flujoNotice }: FlujoChatMessage): boolean => role === 'user' && !flujoNotice;

/** What the chat has of the answer so far. */
export function messagesSince(state: SharedState, { after }: LinkedAsk): FlujoChatMessage[] {
  return state.messages.slice(state.messages.findIndex(({ id }) => id === after) + 1);
}

/** What this chat still waits for from a linked machine. With a new message, or when the question is gone, it waits for nothing. */
export function openLinkedAsk(state: SharedState | undefined): LinkedAsk | undefined {
  const ask = state?.linkedAsk;
  if (!ask || (ask.after !== undefined && !state.messages.some(({ id }) => id === ask.after))) return undefined;
  return messagesSince(state, ask).some(beginsSomethingNew) ? undefined : ask;
}

const saved = (state: SharedState): Promise<void> =>
  saveWhileAnswering(`conversations/${state.conversationId}` as StorageKey, state);

/** The number is on disk before that machine hears of it. */
export function keepLinkedAsk(state: SharedState, ask: LinkedAsk): Promise<void> {
  state.linkedAsk = ask;
  return saved(state);
}

export function keepLinkedCall(state: SharedState, toolCallId: string, call: LinkedCall): Promise<void> {
  state.linkedCalls = { ...state.linkedCalls, [toolCallId]: call };
  return saved(state);
}

const NOT_NOW: ReadonlySet<number> = new Set([423, 429]);
const UNHEARD_STOPS = 'linked-stops';
const STOP_RETRY_CAP_MS = 5_000;
const stopping = new Map<string, Promise<void>>();

interface UnheardStop {
  machineId: string;
  id: string;
  server?: string;
}

function stopPathOf(id: string, server?: string): string {
  return server
    ? `/mcp-proxy/${encodeURIComponent(server)}?call=${encodeURIComponent(id)}&stop=1`
    : `/v1/responses/${encodeURIComponent(id)}/cancel`;
}

async function untilItIsStopped(machineId: string, id: string, server?: string): Promise<void> {
  const path = stopPathOf(id, server);
  for (let failures = 1; ; failures += 1) {
    try {
      const answer = await fleetFetch(machineId, path, { method: 'POST' });
      await answer.body?.cancel();
      if (answer.status < 500 && !NOT_NOW.has(answer.status)) return;
    } catch (error) {
      if (!endsByItself(problemFrom(error).code)) return;
    }
    await waitForMachine(machineId, Math.min(STOP_RETRY_CAP_MS, tryAgainMs(failures)), { unref: true });
  }
}

/**
 * Nobody here waits for this run any more. That machine stops it, also when it only hears of that once it is back or
 * unlocked, and FLUJO was closed meanwhile.
 */
export function stopLinkedRun(machineId: string, id: string, server?: string): Promise<void> {
  const key = workspaceCacheKey(machineId, server ?? '', id);
  const active = stopping.get(key);
  if (active) return active;
  const run = (async () => {
    const entry: UnheardStop = { machineId, id, ...(server ? { server } : {}) };
    const isKept = saveCollectionItem(UNHEARD_STOPS, id, entry)
      .catch(error => log.warn('A stop is forgotten if FLUJO is closed before the other machine hears of it', { machineId, id, error }));
    await untilItIsStopped(machineId, id, server);
    await isKept;
    await deleteCollectionItem(UNHEARD_STOPS, id).catch(error => log.warn('The other machine hears of a stop once more', { machineId, id, error }));
  })().finally(() => { if (stopping.get(key) === run) stopping.delete(key); });
  stopping.set(key, run);
  return run;
}

/** The stops no machine had heard of when FLUJO was closed. */
export async function stopLeftLinkedRuns(): Promise<void> {
  for (const { machineId, id, server } of await listCollectionItems<UnheardStop>(UNHEARD_STOPS)) void stopLinkedRun(machineId, id, server);
}

export function letGoOfLinkedAsk(state: SharedState): void {
  const ask = state.linkedAsk;
  state.linkedAsk = undefined;
  if (ask) void stopLinkedRun(ask.machineId, ask.id);
}

/** The same for the linked calls that are open. */
export function letGoOfLinkedCalls(state: SharedState): void {
  const calls = Object.values(state.linkedCalls ?? {});
  state.linkedCalls = undefined;
  for (const { machineId, id, server } of calls) if (id) void stopLinkedRun(machineId, id, server);
}

export function letGoOfLinkedWork(state: SharedState): void {
  letGoOfLinkedCalls(state);
  letGoOfLinkedAsk(state);
}
