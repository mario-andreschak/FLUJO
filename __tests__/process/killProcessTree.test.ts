/**
 * Unit test for the killProcessTree helper (issue #106).
 *
 * The tree-killing behavior itself is covered end-to-end by the `terminal` timeout
 * test (which spawns a real grandchild). Here we pin the spawn-failure contract: when
 * a child never produced a pid, the helper must be a safe no-op that returns a callable
 * cleanup and never throws.
 */

import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';
import {
  endProcessGroup,
  killProcessTree,
  killProcessTreeAndWait,
} from '@/utils/process/killProcessTree';

describe('killProcessTree', () => {
  it('is a safe no-op when child.pid is undefined (spawn failure)', () => {
    const fakeChild = { pid: undefined } as unknown as ChildProcess;

    let cleanup: (() => void) | undefined;
    expect(() => {
      cleanup = killProcessTree(fakeChild);
    }).not.toThrow();

    expect(typeof cleanup).toBe('function');
    expect(() => cleanup?.()).not.toThrow();
  });
});

describe('killProcessTreeAndWait', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', platformDescriptor!);
  });

  function runningChild(pid = 4242): ChildProcess {
    const child = new EventEmitter() as ChildProcess;
    Object.assign(child, {
      pid,
      exitCode: null,
      signalCode: null,
    });
    return child;
  }

  it('sends SIGTERM then SIGKILL to the POSIX process group when the tree does not exit', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild();
    const pid = child.pid!;
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true as never);

    const result = await killProcessTreeAndWait(child, {
      graceMs: 5,
      finalWaitMs: 5,
    });

    expect(kill.mock.calls).toEqual([
      [-pid, 'SIGTERM'],
      [-pid, 'SIGKILL'],
    ]);
    expect(result).toMatchObject({ exited: false, forced: true, pid });
  });

  it('does not SIGKILL when the tree exits during the SIGTERM grace period', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild();
    const pid = child.pid!;
    const kill = jest.spyOn(process, 'kill').mockImplementation(((_pid: number, signal?: NodeJS.Signals | number) => {
      if (signal === 'SIGTERM') {
        setTimeout(() => {
          Object.assign(child, { exitCode: 0 });
          child.emit('exit', 0, null);
        }, 1);
      }
      return true;
    }) as never);

    const result = await killProcessTreeAndWait(child, {
      graceMs: 20,
      finalWaitMs: 5,
    });

    expect(kill.mock.calls).toEqual([[-pid, 'SIGTERM']]);
    expect(result).toMatchObject({ exited: true, forced: true, pid });
  });
});

describe('endProcessGroup', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const gone = Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', platformDescriptor!);
  });

  /** A group whose members leave once it received one of `endsOn`. */
  function group(endsOn: Array<NodeJS.Signals>) {
    let members = true;
    return jest.spyOn(process, 'kill').mockImplementation(((_pid: number, signal?: NodeJS.Signals | number) => {
      if (!members) throw gone;
      if (endsOn.includes(signal as NodeJS.Signals)) members = false;
      return true;
    }) as never);
  }

  it('ends what a leader left in its group and waits until the group is empty', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const kill = group(['SIGTERM']);
    await expect(endProcessGroup(4242, { graceMs: 1000, finalWaitMs: 5 })).resolves.toBe(true);
    expect(kill.mock.calls).toEqual([[-4242, 'SIGTERM'], [-4242, 0]]);
  });

  it('kills members that outlive the grace period, and waits for them to go', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const kill = group(['SIGKILL']);
    await expect(endProcessGroup(4242, { graceMs: 5, finalWaitMs: 1000 })).resolves.toBe(true);
    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
    expect(kill.mock.calls.at(-1)).toEqual([-4242, 0]);
  });

  it('reports a member that is still there after SIGKILL instead of waiting for it forever', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    group([]);
    await expect(endProcessGroup(4242, { graceMs: 5, finalWaitMs: 5 })).resolves.toBe(false);
  });

  it('signals nothing when the group is already empty, has no id that can be a group of its own, or on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const kill = jest.spyOn(process, 'kill').mockImplementation((() => { throw gone; }) as never);
    await expect(endProcessGroup(4242)).resolves.toBe(true);
    expect(kill.mock.calls).toEqual([[-4242, 'SIGTERM']]);
    kill.mockClear();
    for (const pgid of [undefined, 0, 1, process.pid]) await expect(endProcessGroup(pgid)).resolves.toBe(true);
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await expect(endProcessGroup(4242)).resolves.toBe(true);
    expect(kill).not.toHaveBeenCalled();
  });
});
