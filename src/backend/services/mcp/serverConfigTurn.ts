import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir } from '@/utils/workspace';

const log = createLogger('backend/services/mcp/serverConfigTurn');

// Symbol.for: a turn handed out by one bundle's copy of this module is valid in every other copy.
const TURN: unique symbol = Symbol.for('flujo.serverConfigTurn') as typeof TURN;

/**
 * Proof that the caller holds the app list's turn in its workspace. Only
 * `withServerConfigTurn` hands one out, so the list cannot be read, changed and
 * saved while another save does the same and one of them is lost (#1577).
 */
export type ServerConfigTurn = { readonly [TURN]: string };

// Process-global like the workspace metadata queue: Next request and execution
// bundles each evaluate this module, and every copy must share one queue.
const turnHost = globalThis as typeof globalThis & {
  __flujoServerConfigTurnsV1?: { tails: Map<string, Promise<void>>; held: AsyncLocalStorage<ReadonlySet<string>> };
};
const turns = turnHost.__flujoServerConfigTurnsV1 ??= { tails: new Map(), held: new AsyncLocalStorage() };

/**
 * How long a save waits for the one before it. A save that hangs (a stuck disk) must never
 * block the app list until restart, so after this the next one goes ahead anyway.
 */
export const SERVER_CONFIG_TURN_WAIT_MS = 60_000;

function currentWorkspace(): string {
  return path.resolve(getWorkspaceDataDir());
}

async function waitForTurn(previous: Promise<void>, workspace: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), SERVER_CONFIG_TURN_WAIT_MS); });
  try {
    if (await Promise.race([previous.then(() => 'done' as const), late]) === 'late') {
      log.warn(`An earlier change to the app list in ${workspace} has not finished after ${SERVER_CONFIG_TURN_WAIT_MS / 1000} s; going ahead.`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a read-change-save of the app list when it is this caller's turn in the current
 * workspace. Saves wait for each other instead of failing. A turn taken inside another
 * one for the same workspace runs at once.
 */
export async function withServerConfigTurn<T>(task: (turn: ServerConfigTurn) => Promise<T>): Promise<T> {
  const workspace = currentWorkspace();
  const turn = { [TURN]: workspace } as ServerConfigTurn;
  const held = turns.held.getStore();
  if (held?.has(workspace)) return task(turn);
  // eslint-disable-next-line flujo/queue-through-helper -- who has the turn may take it again inside, and nobody waits for it for ever
  const previous = turns.tails.get(workspace) ?? Promise.resolve();
  let finish!: () => void;
  const mine = new Promise<void>(resolve => { finish = resolve; });
  turns.tails.set(workspace, mine);
  try {
    await waitForTurn(previous, workspace);
    return await turns.held.run(new Set([...(held ?? []), workspace]), () => task(turn));
  } finally {
    finish();
    if (turns.tails.get(workspace) === mine) turns.tails.delete(workspace);
  }
}

/** True when `turn` was handed out for the workspace this code runs in now. */
export function holdsServerConfigTurn(turn: ServerConfigTurn): boolean {
  return turn[TURN] === currentWorkspace();
}
