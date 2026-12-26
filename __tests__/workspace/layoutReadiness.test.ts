import {
  failWorkspaceLayoutPreparation,
  getWorkspaceLayoutPreparation,
  getWorkspaceLayoutStatus,
  setWorkspaceLayoutPreparation,
  waitForWorkspaceLayoutReady,
  retryWorkspaceLayoutNow,
  waitForWorkspaceLayoutRetry,
} from '@/backend/services/workspace/layoutReadiness';
import { waitUntil } from '../helpers/waitFor';

afterEach(() => setWorkspaceLayoutPreparation(undefined));

it('retains the original startup failure for later requests while allowing a retry', async () => {
  const failure = Object.assign(new Error('Damaged workspace capture lock'), {
    code: 'PERSONA_RUNTIME_LOCK_CORRUPT',
  });
  const failed = Promise.reject(failure);
  setWorkspaceLayoutPreparation(failed);
  await expect(waitForWorkspaceLayoutReady()).rejects.toBe(failure);
  failWorkspaceLayoutPreparation(failed, failure);
  expect(getWorkspaceLayoutPreparation()).toBeUndefined();
  expect(getWorkspaceLayoutStatus()).toBe('failed');
  await expect(waitForWorkspaceLayoutReady()).rejects.toBe(failure);

  setWorkspaceLayoutPreparation(Promise.resolve());
  await expect(waitForWorkspaceLayoutReady()).resolves.toBeUndefined();
  expect(getWorkspaceLayoutStatus()).toBe('ready');
  expect(global.__flujo_workspace_layout_error).toBeUndefined();
});

it('does not let an old failed attempt replace a successful successor', async () => {
  let rejectOld!: (error: Error) => void;
  const old = new Promise<void>((_resolve, reject) => { rejectOld = reject; });
  setWorkspaceLayoutPreparation(old);
  setWorkspaceLayoutPreparation(Promise.resolve());
  const failure = new Error('Old preparation failed');
  rejectOld(failure);
  failWorkspaceLayoutPreparation(old, failure);
  await expect(waitForWorkspaceLayoutReady()).resolves.toBeUndefined();
  expect(getWorkspaceLayoutStatus()).toBe('ready');
  expect(global.__flujo_workspace_layout_error).toBeUndefined();
});

it('reports not started only before any preparation has run or after an explicit reset', async () => {
  setWorkspaceLayoutPreparation(undefined);
  await expect(waitForWorkspaceLayoutReady()).rejects.toMatchObject({
    code: 'WORKSPACE_LAYOUT_NOT_STARTED',
  });
});

it('lets a request that arrives before startup began preparing wait for it (#757)', async () => {
  setWorkspaceLayoutPreparation(undefined);
  const startupWaiters = () => globalThis.__flujoStartupWaiters?.size ?? 0;
  const waitersBefore = startupWaiters();
  const waiting = waitForWorkspaceLayoutReady({ deadline: Date.now() + 5000 });
  let settled = false;
  void waiting.then(() => { settled = true; }, () => { settled = true; });
  // The request either waits for startup to change, or (wrongly) answers at once.
  await Promise.race([
    waitUntil(() => startupWaiters() > waitersBefore, { waitingFor: 'the request to wait for startup' }),
    waiting.catch(() => undefined),
  ]);
  expect(settled).toBe(false);
  setWorkspaceLayoutPreparation(Promise.resolve());
  await expect(waiting).resolves.toBeUndefined();
});

it('still reports not started when startup does not begin before the wait ends', async () => {
  setWorkspaceLayoutPreparation(undefined);
  const caller = new AbortController();
  const leaving = waitForWorkspaceLayoutReady({ deadline: Date.now() + 5000, signal: caller.signal });
  caller.abort();
  await expect(leaving).rejects.toMatchObject({ code: 'WORKSPACE_LAYOUT_NOT_STARTED' });
  await expect(waitForWorkspaceLayoutReady({ deadline: Date.now() + 30 })).rejects.toMatchObject({ code: 'WORKSPACE_LAYOUT_NOT_STARTED' });
});

describe('a failed preparation heals without a restart (#1452)', () => {
  const probeTimedOut = () => Object.assign(new Error('Unable to establish this process birth identity'), {
    code: 'PROBE_TIMED_OUT',
  });
  const failedAttempt = (error: Error) => {
    const attempt = Promise.reject(error);
    attempt.catch(() => undefined);
    return attempt;
  };
  /** A restart that fails `failuresLeft` more times, then succeeds. */
  const restartThatHeals = (failuresLeft: number) => {
    const restart = jest.fn((): Promise<unknown> => {
      const attempt = failuresLeft-- > 0 ? failedAttempt(probeTimedOut()) : Promise.resolve('ready');
      setWorkspaceLayoutPreparation(attempt, restart);
      return attempt;
    });
    return restart;
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    setWorkspaceLayoutPreparation(undefined);
    jest.useRealTimers();
  });

  it('tries a preparation that failed once again on the next request after a short pause', async () => {
    const failure = probeTimedOut();
    const restart = restartThatHeals(0);
    setWorkspaceLayoutPreparation(failedAttempt(failure), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toBe(failure);
    expect(getWorkspaceLayoutStatus()).toBe('failed');

    await expect(waitForWorkspaceLayoutReady()).rejects.toBe(failure);
    expect(restart).not.toHaveBeenCalled();

    jest.setSystemTime(Date.now() + 1_000);
    await expect(waitForWorkspaceLayoutReady()).resolves.toBeUndefined();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('ready');
  });

  it('tries again in the background when no request comes', async () => {
    const restart = restartThatHeals(0);
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toThrow();

    await jest.advanceTimersByTimeAsync(1_000);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('ready');
  });

  it('lets a waiting request ride through failed attempts with growing pauses', async () => {
    const restart = restartThatHeals(1);
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    let settled = false;
    const waiting = waitForWorkspaceLayoutReady({ deadline: Date.now() + 60_000 })
      .finally(() => { settled = true; });

    await jest.advanceTimersByTimeAsync(1_000);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('failed');
    await jest.advanceTimersByTimeAsync(1_500);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(500);
    await expect(waiting).resolves.toBeUndefined();
    expect(restart).toHaveBeenCalledTimes(2);
  });

  it('stops waiting at the deadline and reports the failure', async () => {
    const restart = restartThatHeals(Number.POSITIVE_INFINITY);
    const failure = probeTimedOut();
    setWorkspaceLayoutPreparation(failedAttempt(failure), restart);
    const waiting = waitForWorkspaceLayoutReady({ deadline: Date.now() + 1_500 });
    const outcome = expect(waiting).rejects.toMatchObject({ code: 'PROBE_TIMED_OUT' });
    await jest.advanceTimersByTimeAsync(2_000);
    await outcome;
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('waits for the next attempt to settle, and only for as long as the caller waits', async () => {
    let finish!: () => void;
    const restart = jest.fn((): Promise<unknown> => {
      const attempt = new Promise<void>(resolve => { finish = resolve; });
      setWorkspaceLayoutPreparation(attempt, restart);
      return attempt;
    });
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toThrow();

    let settled = false;
    const retried = waitForWorkspaceLayoutRetry({ deadline: Date.now() + 5_000 })
      .finally(() => { settled = true; });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('preparing');
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(4_000);
    await expect(retried).resolves.toBeUndefined();
    expect(getWorkspaceLayoutStatus()).toBe('preparing');

    const again = waitForWorkspaceLayoutRetry({ deadline: Date.now() + 60_000 });
    finish();
    await expect(again).resolves.toBeUndefined();
    expect(getWorkspaceLayoutStatus()).toBe('ready');
  });

  it('reports a retry that fails again instead of calling it progress', async () => {
    const restart = restartThatHeals(Number.POSITIVE_INFINITY);
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toThrow();

    const retried = waitForWorkspaceLayoutRetry({ deadline: Date.now() + 60_000 });
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(retried).resolves.toBeUndefined();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('failed');
  });

  it('tries at once when somebody asks for it, however long the pause has grown', async () => {
    const restart = restartThatHeals(0);
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toThrow();
    retryWorkspaceLayoutNow();
    await waitForWorkspaceLayoutRetry({ deadline: Date.now() });
    expect(restart).toHaveBeenCalledTimes(1);
    expect(getWorkspaceLayoutStatus()).toBe('ready');
  });

  it('forgets a scheduled retry when the gate is reset', async () => {
    const restart = restartThatHeals(0);
    setWorkspaceLayoutPreparation(failedAttempt(probeTimedOut()), restart);
    await expect(waitForWorkspaceLayoutReady()).rejects.toThrow();
    setWorkspaceLayoutPreparation(undefined);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(restart).not.toHaveBeenCalled();
    expect(getWorkspaceLayoutStatus()).toBe('not-started');
  });
});
