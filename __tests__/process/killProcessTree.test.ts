/**
 * Unit test for the killProcessTree helper (issue #106).
 *
 * The tree-killing behavior itself is covered end-to-end by the `terminal` timeout
 * test (which spawns a real grandchild). Here we pin the spawn-failure contract: when
 * a child never produced a pid, the helper must be a safe no-op that returns a callable
 * cleanup and never throws.
 */

import { EventEmitter } from 'events';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { waitUntil } from '../helpers/waitFor';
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

  it('sends SIGTERM then SIGKILL to the POSIX process group when the tree does not exit', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = runningChild();
    const pid = child.pid!;
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true as never);

    const result = await killProcessTreeAndWait(child, {
      graceMs: 5,
      finalWaitMs: 5,
    });

    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([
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
      if (signal === 0 && child.exitCode !== null) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      if (signal === 'SIGTERM') {
        setTimeout(() => {
          Object.assign(child, { exitCode: 0 });
          child.emit('exit', 0, null);
        }, 1);
      }
      return true;
    }) as never);

    const result = await killProcessTreeAndWait(child, {
      graceMs: 1000,
      finalWaitMs: 5,
    });

    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([[-pid, 'SIGTERM']]);
    expect(result).toMatchObject({ exited: true, forced: true, pid });
  });

  const left = `trap '' TERM; sleep 60 >/dev/null 2>&1 & echo $!; trap - TERM`;
  (process.platform === 'win32' ? it.skip : it).each([
    ['ends together with it', `${left}; sleep 60`],
    ['is already gone', left],
  ])('ends a real program that ignores the stop signal when its shell %s', async (_shell, command) => {
    const shell = spawn('bash', ['-c', command], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let printed = '';
    shell.stdout!.on('data', (chunk) => { printed += chunk; });
    await waitUntil(() => printed.includes('\n'), { waitingFor: 'the id of the program' });
    if (command === left) await waitUntil(() => shell.exitCode !== null, { waitingFor: 'the shell to end' });

    await expect(killProcessTreeAndWait(shell, { graceMs: 300 })).resolves.toMatchObject({ exited: true, forced: true });

    const state = spawnSync('ps', ['-o', 'stat=', '-p', printed.trim()], { encoding: 'utf8' }).stdout.trim();
    expect(state).toMatch(/^(Z.*)?$/);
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

  /** `/proc` with one `<pid>/stat` line per entry. */
  function processes(stats: Record<number, string>) {
    jest.spyOn(fs, 'readdir').mockResolvedValue(['self', 'meminfo', ...Object.keys(stats)] as never);
    jest.spyOn(fs, 'readFile').mockImplementation((async (file: string) => stats[Number(file.split('/')[2])]) as never);
  }

  it('does not wait for members that already exited and that nothing collects', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const kill = group([]);
    processes({ 1: '1 (node) S 0 1 1 0', 4242: '4242 (git) Z 1 4242 4242 0', 4250: '4250 (git (x) y) Z 1 4242 4242 0' });
    await expect(endProcessGroup(4242, { graceMs: 60_000 })).resolves.toBe(true);
    expect(kill.mock.calls).toEqual([[-4242, 'SIGTERM'], [-4242, 0]]);
  });

  it('still kills a running member next to one that already exited', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const kill = group([]);
    processes({ 4242: '4242 (git) Z 1 4242 4242 0', 4250: '4250 (git-remote-https) S 1 4242 4242 0' });
    await expect(endProcessGroup(4242, { graceMs: 5, finalWaitMs: 5 })).resolves.toBe(false);
    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
  });

  // The child ends as the leader of its own group; `sleep`, its parent after
  // `exec`, never collects it. That is a container without an init. A child that
  // ends before the `exec` would still be collected by the shell.
  (process.platform === 'linux' ? it : it.skip)('returns at once for a real exited process that its parent never collects', async () => {
    const parent = spawn('sh', ['-c', 'setsid sleep 60 & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      let printed = '';
      parent.stdout!.on('data', (chunk) => { printed += chunk; });
      await waitUntil(() => printed.includes('\n'), { waitingFor: 'the id of the child' });
      const pid = Number(printed);
      const stat = (of: number) => fs.readFile(`/proc/${of}/stat`, 'utf8');
      await waitUntil(async () => (await stat(parent.pid!)).includes('(sleep)') && (await stat(pid)).includes(`(sleep) S ${parent.pid} ${pid} `),
        { waitingFor: 'both programs to run' });
      process.kill(pid, 'SIGKILL');
      await waitUntil(async () => (await stat(pid)).includes(`) Z ${parent.pid} ${pid} `),
        { waitingFor: 'the process to exit' });
      await expect(endProcessGroup(pid, { graceMs: 60_000 })).resolves.toBe(true);
      // eslint-disable-next-line flujo/process-alive-through-helper -- an ended program that is still listed is what this is about
      expect(() => process.kill(-pid, 0)).not.toThrow();
    } finally {
      parent.kill('SIGKILL');
    }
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
