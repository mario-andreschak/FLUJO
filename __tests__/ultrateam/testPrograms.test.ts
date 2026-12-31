/** @jest-environment node */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findInTerminal, findProgramWithoutShell } from '@/backend/services/fleet/programCheck';
import { leftOf } from '@/utils/process/windowsPrograms';

const program = (pid: number, parent: number, started: number) => ({ pid, parent, started, used: 0, name: 'node.exe' });

describe('what a test left behind on Windows (#1965)', () => {
  it('is the program itself while it runs, and what it started once it is gone', () => {
    const test = program(20, 10, 100);
    const helper = program(30, 20, 150);
    expect(leftOf([test], [test, helper])).toEqual([test]);
    expect(leftOf([test], [helper])).toEqual([helper]);
    expect(leftOf([test], [])).toEqual([]);
  });

  it('is never another program that got a number again', () => {
    const test = program(20, 10, 100);
    const olderChildOfTheSameNumber = program(40, 20, 50);
    const reused = program(20, 1, 200);
    const childOfReused = program(50, 20, 250);
    const helper = program(30, 20, 150);
    expect(leftOf([test], [olderChildOfTheSameNumber])).toEqual([]);
    expect(leftOf([test], [reused, childOfReused, helper])).toEqual([helper]);
  });
});

describe('a program that starts without a shell on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'programs-'));
    for (const name of ['npm', 'npm.cmd', 'python.exe']) await writeFile(path.join(folder, name), '');
  });
  beforeEach(() => Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }));
  afterEach(() => Object.defineProperty(process, 'platform', platform));
  afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it('is an .exe file, never npm', async () => {
    const env = { PATH: folder } as unknown as NodeJS.ProcessEnv;
    await expect(findProgramWithoutShell('python', env)).resolves.toBe(path.join(folder, 'python.exe'));
    await expect(findProgramWithoutShell('python.exe', env)).resolves.toBe(path.join(folder, 'python.exe'));
    await expect(findProgramWithoutShell('npm', env)).resolves.toBeNull();
    await expect(findProgramWithoutShell('npm.cmd', env)).resolves.toBeNull();
    await expect(findProgramWithoutShell(path.join(folder, 'python'), env)).resolves.toBe(path.join(folder, 'python.exe'));
  });
});

describe('a program somebody can start in a terminal', () => {
  it('is not one that only npm knows while it runs FLUJO', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'programs-'));
    const ofNpm = path.join(folder, 'node_modules', '.bin');
    const ofThePerson = path.join(folder, 'bin');
    for (const place of [ofNpm, ofThePerson]) await mkdir(place, { recursive: true });
    await writeFile(path.join(ofNpm, 'codex-of-a-test'), '', { mode: 0o755 });
    const env = { PATH: [ofNpm, ofThePerson].join(path.delimiter) } as unknown as NodeJS.ProcessEnv;
    await expect(findInTerminal('codex-of-a-test', env)).resolves.toBeNull();
    await writeFile(path.join(ofThePerson, 'codex-of-a-test'), '', { mode: 0o755 });
    await expect(findInTerminal('codex-of-a-test', env)).resolves.toBe(path.join(ofThePerson, 'codex-of-a-test'));
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
});
