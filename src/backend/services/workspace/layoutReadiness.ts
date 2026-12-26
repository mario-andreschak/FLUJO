/**
 * Lightweight process-wide workspace-layout readiness gate.
 *
 * This module deliberately has no dependency on the migration implementation.
 * Every workspace-aware route imports the gate, so importing migration.ts here
 * would make Webpack pull the full transactional filesystem engine into every
 * route entry and exhaust the production-build heap. The migration module
 * hands its own restart function in when it publishes a preparation.
 *
 * A failed preparation never blocks the workspace until restart (#1452): it is
 * tried again after a short pause that grows with each failure, both in the
 * background and by the next request that arrives once the pause is over.
 */
import { startupChanged, waitForStartup, type StartupWait } from './startupWait';

/** Pause before the first retry of a failed preparation; doubles per failure. */
const FIRST_RETRY_DELAY_MS = 1_000;
/** Longest pause between retries. Each retry still runs; only the gap stops growing. */
const MAX_RETRY_DELAY_MS = 60_000;

type RestartPreparation = () => Promise<unknown>;

interface LayoutRetryState {
  restart?: RestartPreparation;
  failures: number;
  dueAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

declare global {
  // Global-backed because Next.js evaluates modules in several server graphs.
  // The migration module owns creation/retry; request handlers only await it.
  var __flujo_workspace_migration_promise: Promise<unknown> | undefined;
  var __flujo_workspace_layout_status: WorkspaceLayoutStatus | undefined;
  var __flujo_workspace_layout_error: unknown;
  var __flujo_workspace_layout_retry: LayoutRetryState | undefined;
}

export type WorkspaceLayoutStatus = 'not-started' | 'preparing' | 'ready' | 'failed';

export class WorkspaceLayoutNotStartedError extends Error {
  readonly code = 'WORKSPACE_LAYOUT_NOT_STARTED';

  constructor() {
    super('Workspace layout preparation has not started.');
    this.name = 'WorkspaceLayoutNotStartedError';
  }
}

function retryState(): LayoutRetryState {
  return global.__flujo_workspace_layout_retry ??= { failures: 0, dueAt: 0 };
}

function cancelRetryTimer(state: LayoutRetryState): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = undefined;
}

export function getWorkspaceLayoutPreparation<T = unknown>(): Promise<T> | undefined {
  return global.__flujo_workspace_migration_promise as Promise<T> | undefined;
}

export function getWorkspaceLayoutStatus(): WorkspaceLayoutStatus {
  return global.__flujo_workspace_layout_status ?? 'not-started';
}

/**
 * Publish the shared preparation. `restart` starts a fresh attempt (and
 * publishes it here); without one, a failure stays until someone publishes a
 * new preparation. Publishing `undefined` resets the gate completely.
 */
export function setWorkspaceLayoutPreparation<T>(
  promise: Promise<T> | undefined,
  restart?: RestartPreparation,
): void {
  global.__flujo_workspace_migration_promise = promise;
  global.__flujo_workspace_layout_status = promise ? 'preparing' : 'not-started';
  global.__flujo_workspace_layout_error = undefined;
  const state = retryState();
  cancelRetryTimer(state);
  if (!promise) {
    global.__flujo_workspace_layout_retry = { failures: 0, dueAt: 0 };
    return;
  }
  if (restart) state.restart = restart;
  startupChanged();

  // Observe completion without replacing the shared promise. Routes can inspect
  // this state without awaiting a potentially long first-run migration, while
  // data-bearing routes continue to await the original barrier.
  void promise.then(
    () => {
      if (global.__flujo_workspace_migration_promise !== promise) return;
      global.__flujo_workspace_layout_status = 'ready';
      const settled = retryState();
      settled.failures = 0;
      settled.dueAt = 0;
      cancelRetryTimer(settled);
      startupChanged();
    },
    error => failWorkspaceLayoutPreparation(promise, error),
  );
}

/** Record a failed attempt and schedule the next one; a newer attempt is left alone. */
export function failWorkspaceLayoutPreparation<T>(promise: Promise<T>, error: unknown): void {
  if (global.__flujo_workspace_migration_promise !== promise) return;
  global.__flujo_workspace_migration_promise = undefined;
  global.__flujo_workspace_layout_status = 'failed';
  global.__flujo_workspace_layout_error = error;
  const state = retryState();
  state.failures += 1;
  const delay = Math.min(FIRST_RETRY_DELAY_MS * 2 ** (state.failures - 1), MAX_RETRY_DELAY_MS);
  state.dueAt = Date.now() + delay;
  cancelRetryTimer(state);
  if (state.restart) {
    state.timer = setTimeout(() => {
      state.timer = undefined;
      restartFailedPreparation();
    }, delay);
    state.timer.unref?.();
  }
  startupChanged();
}

function retryIsDue(): boolean {
  const state = retryState();
  return Boolean(state.restart) && Date.now() >= state.dueAt;
}

/** Start the next attempt of a failed preparation once its pause is over. */
function restartFailedPreparation(): Promise<unknown> | undefined {
  const state = retryState();
  if (getWorkspaceLayoutPreparation() || getWorkspaceLayoutStatus() !== 'failed') {
    return getWorkspaceLayoutPreparation();
  }
  if (!state.restart || Date.now() < state.dueAt) return undefined;
  cancelRetryTimer(state);
  try {
    void state.restart().catch(() => undefined);
  } catch (error) {
    // A restart that throws before publishing counts as one more failed attempt.
    const attempt = Promise.reject(error);
    attempt.catch(() => undefined);
    global.__flujo_workspace_migration_promise = attempt;
    failWorkspaceLayoutPreparation(attempt, error);
  }
  return getWorkspaceLayoutPreparation();
}

/** Whoever waits may just have repaired what stood in the way, so the next attempt does not sit out its pause. */
export function retryWorkspaceLayoutNow(): void {
  retryState().dueAt = 0;
  restartFailedPreparation();
}

/** Why the last attempt failed; nothing while the next one runs or once one succeeded. */
export const getWorkspaceLayoutError = (): unknown => global.__flujo_workspace_layout_error;

/** True from the first failure until a preparation succeeds or the gate is reset. */
export function isWorkspaceLayoutRetrying(): boolean {
  return retryState().failures > 0;
}

/**
 * True once two attempts in a row have failed. One quick failure (another
 * FLUJO held the lock, a file was busy) is often followed by a long, healthy
 * attempt; a second failure means it is not healing by itself yet.
 */
export function hasWorkspaceLayoutFailedRepeatedly(): boolean {
  return retryState().failures >= 2;
}

/**
 * Wait until the next attempt of a failed preparation has succeeded or failed
 * again, starting it as soon as it is due. Ends at the deadline even while the
 * attempt still runs, so a caller can report progress on a long preparation.
 */
export async function waitForWorkspaceLayoutRetry(wait: StartupWait): Promise<void> {
  const failuresBefore = retryState().failures;
  await waitForStartup(() => {
    const status = getWorkspaceLayoutStatus();
    if (status === 'ready' || status === 'not-started' || retryState().failures > failuresBefore) return true;
    restartFailedPreparation();
    return false;
  }, wait);
}

function layoutFailure(): unknown {
  return global.__flujo_workspace_layout_error ?? new Error('Workspace layout preparation failed.');
}

/**
 * Await the startup-owned migration without importing its implementation.
 *
 * With `wait`, a request that arrives before startup has begun preparing the
 * layout waits for it to begin, and a request that meets a failed preparation
 * waits for the next attempt, until the deadline or until the caller leaves.
 * Without `wait` the next attempt still starts when it is due, but a failure is
 * reported at once.
 */
export async function waitForWorkspaceLayoutReady(wait?: StartupWait): Promise<void> {
  if (wait && !getWorkspaceLayoutPreparation() && getWorkspaceLayoutStatus() === 'not-started') {
    await waitForStartup(() => getWorkspaceLayoutPreparation() !== undefined || getWorkspaceLayoutStatus() !== 'not-started', wait);
  }
  for (;;) {
    const promise = getWorkspaceLayoutPreparation() ?? restartFailedPreparation();
    if (!promise) {
      if (getWorkspaceLayoutStatus() !== 'failed') throw new WorkspaceLayoutNotStartedError();
      const nextAttempt = () => getWorkspaceLayoutPreparation() !== undefined
        || getWorkspaceLayoutStatus() !== 'failed'
        || retryIsDue();
      if (!wait || !retryState().restart || !(await waitForStartup(nextAttempt, wait))) throw layoutFailure();
      continue;
    }
    try {
      await promise;
      return;
    } catch (error) {
      failWorkspaceLayoutPreparation(promise, error);
      if (!wait || !retryState().restart || wait.signal?.aborted || Date.now() >= wait.deadline) throw error;
    }
  }
}
