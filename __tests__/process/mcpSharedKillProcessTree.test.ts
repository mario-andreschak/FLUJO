/**
 * Unit tests for @flujo-ai/mcp-shared's killProcessTreeAndWait (issue #1846).
 *
 * Verifies that on POSIX, observing ChildProcess "close" is not sufficient when
 * background members of the detached process group are still tearing down or
 * ignoring SIGTERM after closing stdio pipes.
 */
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { killProcessTree, killProcessTreeAndWait } from '../../mcp-servers/shared/src/index';

describe('mcp-shared killProcessTree', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', platformDescriptor!);
  });

  function runningChild(pid = 6130): ChildProcess {
    const child = new EventEmitter() as ChildProcess;
    Object.assign(child, {
      pid,
      exitCode: null,
      signalCode: null,
    });
    return child;
  }

  function esrchError(): NodeJS.ErrnoException {
    const error = new Error('ESRCH') as NodeJS.ErrnoException;
    error.code = 'ESRCH';
    return error;
  }

  it('still kills what a shell left in its group when the shell itself is gone', () => {
    jest.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const child = runningChild(6140);
      const kill = jest.spyOn(process, 'kill').mockImplementation((() => true) as never);
      killProcessTree(child, 50)();
      jest.advanceTimersByTime(50);
      expect(kill).toHaveBeenLastCalledWith(-6140, 'SIGKILL');
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends nothing more once the group is empty', () => {
    jest.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const child = runningChild(6141);
      const kill = jest.spyOn(process, 'kill').mockImplementation(((_target: number, signal?: NodeJS.Signals | number) => {
        if (signal === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
        return true;
      }) as never);
      killProcessTree(child, 50)();
      jest.advanceTimersByTime(50);
      expect(kill).not.toHaveBeenCalledWith(-6141, 'SIGKILL');
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits on POSIX until the process group is empty even after close fires', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild(6130);
    const pid = child.pid!;
    let alivePollsRemaining = 3;

    const kill = jest.spyOn(process, 'kill').mockImplementation(((target: number, signal?: NodeJS.Signals | number) => {
      if (target === -pid && signal === 'SIGTERM') {
        setTimeout(() => child.emit('close', 0, null), 1);
        return true;
      }
      if (target === -pid && signal === 0) {
        if (alivePollsRemaining > 0) {
          alivePollsRemaining -= 1;
          return true;
        }
        throw esrchError();
      }
      return true;
    }) as never);

    const result = await killProcessTreeAndWait(child, 200, 500);

    expect(result.exited).toBe(true);
    expect(result.pid).toBe(pid);
    expect(alivePollsRemaining).toBe(0);
    expect(kill).toHaveBeenCalledWith(-pid, 'SIGTERM');
    expect(kill).toHaveBeenCalledWith(-pid, 0);
    expect(kill).not.toHaveBeenCalledWith(-pid, 'SIGKILL');
  });

  it('keeps SIGKILL escalation active on POSIX if the process group outlives close', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild(6131);
    const pid = child.pid!;
    let killedBySigkill = false;

    const kill = jest.spyOn(process, 'kill').mockImplementation(((target: number, signal?: NodeJS.Signals | number) => {
      if (target === -pid && signal === 'SIGTERM') {
        setTimeout(() => child.emit('close', 0, null), 1);
        return true;
      }
      if (target === -pid && signal === 'SIGKILL') {
        killedBySigkill = true;
        return true;
      }
      if (target === -pid && signal === 0) {
        if (!killedBySigkill) return true;
        throw esrchError();
      }
      return true;
    }) as never);

    const result = await killProcessTreeAndWait(child, 25, 250);

    expect(result.exited).toBe(true);
    expect(killedBySigkill).toBe(true);
    expect(kill).toHaveBeenCalledWith(-pid, 'SIGTERM');
    expect(kill).toHaveBeenCalledWith(-pid, 'SIGKILL');
  });

  it('reports exited false on POSIX when the process group never exits before the deadline', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild(6132);
    const pid = child.pid!;

    jest.spyOn(process, 'kill').mockImplementation(((target: number, signal?: NodeJS.Signals | number) => {
      if (target === -pid && signal === 'SIGTERM') {
        setTimeout(() => child.emit('close', 0, null), 1);
        return true;
      }
      return true;
    }) as never);

    const result = await killProcessTreeAndWait(child, 15, 25);

    expect(result.exited).toBe(false);
    expect(result.pid).toBe(pid);
  });
});
