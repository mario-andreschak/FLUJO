import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

const posix = process.platform === 'win32' ? it.skip : it;
const started: { child: ChildProcessWithoutNullStreams; ended: Promise<unknown>; directory: string }[] = [];

function probe(mode: string) {
  const directory = mkdtempSync(join(tmpdir(), 'native-archive-fifo-'));
  const child = spawn(process.execPath, [join(process.cwd(), '__tests__/flow/fixtures/nativeArchiveFifo.cjs'),
    process.cwd(), directory, mode], { windowsHide: true });
  const ended = once(child, 'close');
  started.push({ child, ended, directory });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', text => { output.stdout += text; });
  child.stderr.setEncoding('utf8').on('data', text => { output.stderr += text; });
  return { child, ended, output };
}

afterEach(async () => {
  for (const { child, ended, directory } of started.splice(0)) {
    child.kill('SIGKILL');
    await ended;
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('native-archive-fifo-')) throw new Error('Unsafe FIFO fixture cleanup');
    rmSync(target, { recursive: true, force: true });
  }
});

describe('native archive nonblocking descriptor validation', () => {
  posix.each(['snapshot', 'companion'])('rejects a real %s FIFO without reading its payload or leaking admission', async mode => {
    const { child, ended, output } = probe(mode);
    await ended;
    expect(output.stderr).toBe('opening\n');
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(output.stdout)).toMatchObject({ denied: true, nonblocking: true,
      closedDescriptors: mode === 'snapshot' ? 1 : 2, targetReads: 0, activeReads: 0 });
  });
  posix('the blocking predecessor control stays stuck opening the FIFO', async () => {
    const { child, ended, output } = probe('blocking-control');
    await Promise.race([once(child.stderr, 'data'), ended]);
    await Promise.race([pause(500), ended]);
    expect(output).toEqual({ stdout: '', stderr: 'opening\n' });
    expect(child.exitCode).toBeNull();
  });
});
