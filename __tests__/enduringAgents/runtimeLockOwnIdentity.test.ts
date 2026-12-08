import { promises as fs } from 'fs';

import {
  _getPersonaRuntimeLockProcessBirthMarkerForTests,
  _queryWindowsProcessBirthMarkerForTests,
  _setPersonaRuntimeLockProcessBirthProbeForTests,
  _setPersonaRuntimeLockProcessBirthProbeRunnerForTests,
  initializePersonaRuntimeLockProcessIdentity,
  probeRuntimeProcessIdentity,
  captureRuntimeChildIdentity,
  withPersonaRuntimeLock,
} from '@/backend/services/enduringAgents/runtimeLock';
import {
  _setPersonaRuntimeClockForTests,
  type PersonaRuntimeClock,
} from '@/backend/services/enduringAgents/runtimeClock';

jest.mock('@/utils/storage/backend', () => ({
  assertSafeCollectionId: jest.fn(),
  runInWriteChain: (_key: string, task: () => Promise<unknown>) => task(),
}));
jest.mock('@/utils/workspace', () => ({
  ensureWorkspaceDirs: jest.fn(async () => undefined),
  getCurrentWorkspace: () => 'own-identity-test',
  getWorkspaceDbDir: () => '/own-identity-test/db',
}));

const marker = 'win32-v2:638927322190000000';
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
let savedIdentity: Promise<string | null> | undefined;
let savedClock: PersonaRuntimeClock | undefined;
let savedSystemRoot: string | undefined;
let elapsed: number;
let sleep: jest.Mock<Promise<void>, [number]>;

beforeEach(() => {
  savedIdentity = global.__flujo_enduring_agent_process_birth_marker_v2;
  global.__flujo_enduring_agent_process_birth_marker_v2 = undefined;
  savedSystemRoot = process.env.SystemRoot;
  process.env.SystemRoot = 'C:\\Windows';
  elapsed = 0;
  sleep = jest.fn(async (ms: number) => { elapsed += ms; });
  savedClock = _setPersonaRuntimeClockForTests({
    now: () => elapsed,
    monotonicNow: () => elapsed,
    sleep,
    setTimer: () => { throw new Error('Unexpected timer in own-identity initialization.'); },
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor);
  global.__flujo_enduring_agent_process_birth_marker_v2 = savedIdentity;
  _setPersonaRuntimeLockProcessBirthProbeForTests();
  _setPersonaRuntimeLockProcessBirthProbeRunnerForTests();
  _setPersonaRuntimeClockForTests(savedClock);
  if (savedSystemRoot === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = savedSystemRoot;
  jest.restoreAllMocks();
});

describe('Persona runtime own-process birth identity', () => {
  it('requires a fresh comparable birth observation for admission on every probe', async () => {
    const identity = { pid: 12345, processInstanceId: 'owned-instance', processBirthMarkerV2: marker };
    const probe = jest.fn().mockResolvedValueOnce(marker).mockResolvedValueOnce(null)
      .mockResolvedValueOnce('win32-v2:638927322190000001')
      .mockRejectedValueOnce(Object.assign(new Error('private probe details'), { killed: true }));
    _setPersonaRuntimeLockProcessBirthProbeForTests(probe);
    await expect(probeRuntimeProcessIdentity(identity)).resolves.toBe(true);
    await expect(probeRuntimeProcessIdentity(identity)).resolves.toBe(false);
    await expect(probeRuntimeProcessIdentity(identity)).resolves.toBe(false);
    await expect(probeRuntimeProcessIdentity(identity)).resolves.toBe(false);
    expect(probe.mock.calls).toEqual([[12345], [12345], [12345], [12345]]);
    for (const invalid of [{ ...identity, pid: 0 }, { ...identity, processInstanceId: '' },
      { ...identity, processBirthMarkerV2: 'unversioned-marker' }]) {
      await expect(probeRuntimeProcessIdentity(invalid)).resolves.toBe(false);
    }
    expect(probe).toHaveBeenCalledTimes(4);
  });

  it('uses bounded startup probes for a new owned child and retains fail-closed exhaustion', async () => {
    // Keep the production platform/startup selection; replace only its OS runner.
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    const childPid = process.pid + 1;
    const runner = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('cold startup'), { killed: true }))
      .mockResolvedValueOnce({ stdout: '638927322190000000\r\n' });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    await expect(captureRuntimeChildIdentity(childPid)).resolves.toMatchObject({ pid: childPid, processBirthMarkerV2: marker });
    expect(runner.mock.calls.map(call => call[2].timeout)).toEqual([10_000, 30_000]);
    runner.mockReset().mockResolvedValue({ stdout: 'invalid observation' });
    await expect(captureRuntimeChildIdentity(childPid)).rejects.toThrow('Child process birth identity is unavailable.');
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it('keeps concurrent foreign-owner observations short while owned child establishment waits', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    let resolveChild!: (value: { stdout: string }) => void;
    const runner = jest.fn().mockImplementationOnce(() => new Promise<{ stdout: string }>(resolve => { resolveChild = resolve; }))
      .mockResolvedValue({ stdout: '638927322190000000' });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    const child = captureRuntimeChildIdentity(process.pid + 1);
    await expect(_queryWindowsProcessBirthMarkerForTests(process.pid + 2)).resolves.toBe(marker);
    expect(runner.mock.calls.map(call => call[2].timeout)).toEqual([10_000, 900]);
    resolveChild({ stdout: '638927322190000000' });
    await expect(child).resolves.toMatchObject({ processBirthMarkerV2: marker });
  });
  it('shares the complete transient-failure retry sequence and caches its successful identity', async () => {
    const probe = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { killed: true }))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(marker);
    _setPersonaRuntimeLockProcessBirthProbeForTests(probe);

    await expect(Promise.all([
      initializePersonaRuntimeLockProcessIdentity(),
      initializePersonaRuntimeLockProcessIdentity(),
      _getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid),
    ])).resolves.toEqual([undefined, undefined, marker]);
    expect(probe.mock.calls).toEqual([[process.pid], [process.pid], [process.pid]]);
    expect(sleep.mock.calls).toEqual([[100], [100]]);

    await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
    await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('shares in-flight initialization with a separately evaluated route bundle', async () => {
    let settleFirst!: (value: string | null) => void;
    const probe = jest.fn()
      .mockImplementationOnce(() => new Promise<string | null>((resolve) => { settleFirst = resolve; }))
      .mockResolvedValueOnce(marker);
    _setPersonaRuntimeLockProcessBirthProbeForTests(probe);
    const first = initializePersonaRuntimeLockProcessIdentity();
    let sibling!: Promise<void>;
    await jest.isolateModulesAsync(async () => {
      const bundle = await import('@/backend/services/enduringAgents/runtimeLock');
      const siblingProbe = jest.fn().mockRejectedValue(new Error('Sibling must join the existing sequence.'));
      bundle._setPersonaRuntimeLockProcessBirthProbeForTests(siblingProbe);
      sibling = bundle.initializePersonaRuntimeLockProcessIdentity();
      settleFirst(null);
      await expect(Promise.all([first, sibling])).resolves.toEqual([undefined, undefined]);
      expect(siblingProbe).not.toHaveBeenCalled();
    });
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('exhausts a shared bounded sequence, then allows a new initialization attempt', async () => {
    const probe = jest.fn(async () => {
      elapsed += 3_000;
      throw Object.assign(new Error('command and environment details must stay private'), { killed: true });
    });
    _setPersonaRuntimeLockProcessBirthProbeForTests(probe);
    const outcomes = await Promise.allSettled([
      initializePersonaRuntimeLockProcessIdentity(),
      initializePersonaRuntimeLockProcessIdentity(),
    ]);
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: new Error('Unable to establish this process birth identity for Persona locking. '
          + 'Failed after 3 attempts: process birth probe timed out.'),
      });
    }
    expect(probe).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[100], [100]]);
    expect(elapsed).toBe(9_200);
    expect(global.__flujo_enduring_agent_process_birth_marker_v2).toBeUndefined();

    const recoveredProbe = jest.fn().mockResolvedValue(marker);
    _setPersonaRuntimeLockProcessBirthProbeForTests(recoveredProbe);
    await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
    expect(recoveredProbe).toHaveBeenCalledTimes(1);
    expect(global.__flujo_enduring_agent_process_birth_marker_v2).toBeDefined();
  });

  it('does not create a lock candidate or execute protected work without its own identity', async () => {
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    jest.spyOn(fs, 'realpath').mockImplementation(async (input) => String(input));
    const write = jest.spyOn(fs, 'writeFile');
    const link = jest.spyOn(fs, 'link');
    const protectedWork = jest.fn();
    _setPersonaRuntimeLockProcessBirthProbeForTests(async () => null);

    await expect(withPersonaRuntimeLock('persona_identity_unavailable', protectedWork))
      .rejects.toThrow('probe returned no valid birth identity');
    expect(write).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
    expect(protectedWork).not.toHaveBeenCalled();
  });

  it.each([null, 'win32-v2:not-ticks'])(
    'fails closed on an invalid identity cached by an older bundle, then recovers: %j',
    async (cachedMarker) => {
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
      jest.spyOn(fs, 'realpath').mockImplementation(async (input) => String(input));
      const write = jest.spyOn(fs, 'writeFile');
      const link = jest.spyOn(fs, 'link');
      const protectedWork = jest.fn();
      const probe = jest.fn().mockResolvedValue(marker);
      _setPersonaRuntimeLockProcessBirthProbeForTests(probe);
      global.__flujo_enduring_agent_process_birth_marker_v2 = Promise.resolve(cachedMarker);

      await expect(withPersonaRuntimeLock('persona_legacy_identity', protectedWork))
        .rejects.toThrow('Shared process birth identity is missing or invalid.');
      expect(probe).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(link).not.toHaveBeenCalled();
      expect(protectedWork).not.toHaveBeenCalled();
      expect(global.__flujo_enduring_agent_process_birth_marker_v2).toBeUndefined();

      await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
      await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
      expect(probe).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['dead:linux-zombie', 'win32-v2:not-ticks', 'unversioned-marker'])(
    'does not cache an invalid own-process observation: %s',
    async (invalidMarker) => {
      const probe = jest.fn().mockResolvedValue(invalidMarker);
      _setPersonaRuntimeLockProcessBirthProbeForTests(probe);
      await expect(initializePersonaRuntimeLockProcessIdentity())
        .rejects.toThrow('probe returned an invalid birth identity');
      expect(probe).toHaveBeenCalledTimes(3);
      expect(global.__flujo_enduring_agent_process_birth_marker_v2).toBeUndefined();
    },
  );

  it('reports a concise spawn-failure category without exposing subprocess details', async () => {
    _setPersonaRuntimeLockProcessBirthProbeForTests(async () => {
      throw Object.assign(new Error('private command text'), { code: 'ENOENT' });
    });
    await expect(initializePersonaRuntimeLockProcessIdentity()).rejects.toThrow(
      'Failed after 3 attempts: process birth probe failed (ENOENT).',
    );
  });

  it('allows 10 seconds for its own Windows probe while keeping foreign probes at 900 ms', async () => {
    const runner = jest.fn().mockResolvedValue({ stdout: '638927322190000000\r\n' });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    await expect(_queryWindowsProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
    await expect(_queryWindowsProcessBirthMarkerForTests(process.pid + 1)).resolves.toBe(marker);
    expect(runner.mock.calls[0][2]).toMatchObject({ timeout: 10_000, windowsHide: true });
    expect(runner.mock.calls[1][2]).toMatchObject({ timeout: 900, windowsHide: true });
  });

  it('waits for a late own-process answer by raising the limit after each timeout (#1452)', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    const answersAfterMs = 25_000;
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < answersAfterMs) throw Object.assign(new Error('timeout'), { killed: true });
      return { stdout: '638927322190000000' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);

    await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
    await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
    expect(runner.mock.calls.map(call => call[2].timeout)).toEqual([10_000, 30_000]);
  });

  it('keeps each round of own-process tries inside a budget that grows slowly and stops at five minutes (#1452)', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      elapsed += options.timeout;
      throw Object.assign(new Error('timeout'), { killed: true });
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    const round = async () => {
      runner.mockClear();
      const startedAt = elapsed;
      await expect(initializePersonaRuntimeLockProcessIdentity()).rejects.toThrow('process birth probe timed out');
      expect(global.__flujo_enduring_agent_process_birth_marker_v2).toBeUndefined();
      return { timeouts: runner.mock.calls.map(call => call[2].timeout), spent: elapsed - startedAt };
    };

    const first = await round();
    expect(first.timeouts).toEqual([10_000, 30_000, 79_800]);
    expect(first.spent).toBeLessThanOrEqual(120_000);
    for (const budget of [120_000, 180_000, 270_000, 300_000, 300_000]) {
      const next = await round();
      expect(next.timeouts).toEqual([budget]);
      expect(next.spent).toBeLessThanOrEqual(budget);
    }
  });

  it('gets the answer of a machine slower than the first budget in a later round', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    const answersAfterMs = 200_000;
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < answersAfterMs) {
        elapsed += options.timeout;
        throw Object.assign(new Error('timeout'), { killed: true });
      }
      elapsed += answersAfterMs;
      return { stdout: '638927322190000000' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);

    let failedRounds = 0;
    while (failedRounds < 10 && !(await initializePersonaRuntimeLockProcessIdentity().then(() => true, () => false))) {
      failedRounds += 1;
    }
    expect(failedRounds).toBe(3);
    await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
  });

  it('still waits for a slow answer inside a later round', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    let answersAfterMs = Number.POSITIVE_INFINITY;
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < answersAfterMs) {
        elapsed += options.timeout;
        throw Object.assign(new Error('timeout'), { killed: true });
      }
      elapsed += answersAfterMs;
      return { stdout: '638927322190000000' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    await expect(initializePersonaRuntimeLockProcessIdentity()).rejects.toThrow('process birth probe timed out');

    answersAfterMs = 100_000;
    await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
    await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
  });

  it('lets a slow foreign probe answer on the next look, then falls back after quick answers (#1452)', async () => {
    let answersAfterMs = 2_000;
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < answersAfterMs) throw Object.assign(new Error('timeout'), { killed: true });
      return { stdout: '638927322190000000' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    const foreign = process.pid + 1;

    await expect(_queryWindowsProcessBirthMarkerForTests(foreign)).resolves.toBeNull();
    await expect(_queryWindowsProcessBirthMarkerForTests(foreign)).resolves.toBe(marker);
    answersAfterMs = 0;
    await expect(_queryWindowsProcessBirthMarkerForTests(foreign)).resolves.toBe(marker);
    await expect(_queryWindowsProcessBirthMarkerForTests(foreign)).resolves.toBe(marker);
    const timeouts = runner.mock.calls.map(call => call[2].timeout);
    expect(timeouts.slice(0, 2)).toEqual([900, 2_700]);
    expect(timeouts[2]).toBeLessThan(timeouts[1]);
    expect(timeouts[3]).toBeLessThan(timeouts[2]);
  });

  it('keeps a foreign probe inside the lock acquisition budget however slow the machine is', async () => {
    const runner = jest.fn(async (_executable: string, _args: string[], _options: { timeout: number }): Promise<{ stdout: string }> => {
      throw Object.assign(new Error('timeout'), { killed: true });
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    for (let look = 0; look < 4; look += 1) {
      await expect(_queryWindowsProcessBirthMarkerForTests(process.pid + 1)).resolves.toBeNull();
    }
    expect(runner.mock.calls.map(call => call[2].timeout)).toEqual([900, 2_700, 5_000, 5_000]);
  });

  it('establishes a valid identity after a cold Windows startup longer than three seconds', async () => {
    const startupMs = 4_831;
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < startupMs) throw Object.assign(new Error('timeout'), { killed: true });
      return { stdout: '638927322190000000\r\n' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    _setPersonaRuntimeLockProcessBirthProbeForTests(_queryWindowsProcessBirthMarkerForTests);

    await expect(initializePersonaRuntimeLockProcessIdentity()).resolves.toBeUndefined();
    await expect(_getPersonaRuntimeLockProcessBirthMarkerForTests(process.pid)).resolves.toBe(marker);
    expect(runner).toHaveBeenCalledTimes(1);
    // The longer bootstrap must never turn a timed-out foreign observation
    // into evidence that another owner's lock can be retired.
    await expect(_queryWindowsProcessBirthMarkerForTests(process.pid + 1)).resolves.toBeNull();
    expect(runner.mock.calls[1][2]).toMatchObject({ timeout: 900 });
  });

  (process.platform === 'win32' ? it : it.skip)('allows cold owned-child admission but rejects an invalid identity without relaxing foreign observations', async () => {
    const runner = jest.fn(async (_executable: string, _args: string[], options: { timeout: number }) => {
      if (options.timeout < 4_831) throw Object.assign(new Error('timeout'), { killed: true });
      return { stdout: '638927322190000000\r\n' };
    });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(runner);
    await expect(captureRuntimeChildIdentity(process.pid + 1)).resolves.toMatchObject({
      pid: process.pid + 1, processBirthMarkerV2: marker,
    });
    expect(runner.mock.calls[0][2]).toMatchObject({ timeout: 10_000, windowsHide: true });
    await expect(_queryWindowsProcessBirthMarkerForTests(process.pid + 1)).resolves.toBeNull();
    expect(runner.mock.calls[1][2]).toMatchObject({ timeout: 900 });
    _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(jest.fn().mockResolvedValue({ stdout: 'not-an-identity' }));
    await expect(captureRuntimeChildIdentity(process.pid + 1)).rejects.toThrow('Child process birth identity is unavailable.');
  });

  it.each(['', '0', '-123', '1.5', '123\n456', 'warning: process lookup\n123'])(
    'rejects unexpected Windows probe output: %j',
    async (stdout) => {
      _setPersonaRuntimeLockProcessBirthProbeRunnerForTests(jest.fn().mockResolvedValue({ stdout }));
      await expect(_queryWindowsProcessBirthMarkerForTests(process.pid)).resolves.toBeNull();
    },
  );
});
