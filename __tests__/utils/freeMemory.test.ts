import os from 'node:os';
import vm from 'node:vm';
import { nextTurn } from '../helpers/waitFor';

const mockVmStat = jest.fn();
jest.mock('node:child_process', () => {
  const actual = jest.requireActual('node:child_process');
  const { promisify: promisified } = jest.requireActual('node:util');
  return { ...actual, execFile: Object.assign(() => undefined, { [promisified.custom]: (...args: unknown[]) => mockVmStat(...args) }) };
});

/** Measured on a Mac of GitHub with 7 GB on December 25, 2026, after it had read many files. Node said 110 MB. */
const BUSY_MAC = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     4411.
Pages active:                                 186258.
Pages inactive:                               182944.
Pages speculative:                              3037.
Pages wired down:                              57379.
Pages purgeable:                                  30.
File-backed pages:                            265594.
Anonymous pages:                              106645.
`;
const HANDED_BACK = (265594 + 30 - 3037) * 16384;
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { ...platform, value });
const load = () => {
  let loaded!: typeof import('@/utils/freeMemory');
  jest.isolateModules(() => { loaded = jest.requireActual('@/utils/freeMemory'); });
  return loaded;
};

describe('memory a program can have now', () => {
  beforeEach(() => {
    mockVmStat.mockReset().mockResolvedValue({ stdout: BUSY_MAC, stderr: '' });
    jest.spyOn(process, 'availableMemory').mockReturnValue(110_000_000);
    jest.spyOn(os, 'totalmem').mockReturnValue(7_516_192_768);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', platform);
  });

  it('counts what a Mac hands back at once, which Node calls taken', async () => {
    onPlatform('darwin');
    const { measuredFreeMemoryBytes, freeMemoryBytes } = load();
    await expect(measuredFreeMemoryBytes()).resolves.toBe(110_000_000 + HANDED_BACK);
    expect(freeMemoryBytes()).toBe(110_000_000 + HANDED_BACK);
  });

  it('never says more than the computer has, and keeps what Node says when a Mac does not answer', async () => {
    onPlatform('darwin');
    jest.spyOn(process, 'availableMemory').mockReturnValue(6_000_000_000);
    await expect(load().measuredFreeMemoryBytes()).resolves.toBe(7_516_192_768);
    mockVmStat.mockRejectedValue(new Error('no answer'));
    await expect(load().measuredFreeMemoryBytes()).resolves.toBe(6_000_000_000);
  });

  it('believes Node on Linux and Windows, where it counts that memory itself', async () => {
    for (const other of ['linux', 'win32'] as const) {
      onPlatform(other);
      await expect(load().measuredFreeMemoryBytes()).resolves.toBe(110_000_000);
    }
    expect(mockVmStat).not.toHaveBeenCalled();
  });
});

describe('memory that nothing needs any more', () => {
  const unused = new FinalizationRegistry((tell: (value?: unknown) => void) => tell());
  const collector = globalThis.gc;
  afterEach(() => {
    jest.restoreAllMocks();
    globalThis.gc = collector;
  });

  it('is cleared away when somebody finds too little, without the measurement that can stop V8 for good', async () => {
    const measuring = jest.spyOn(vm, 'measureMemory');
    const cleared = new Promise(resolve => { unused.register({}, resolve); });
    load().clearUnusedMemory();
    await cleared;
    expect(measuring).not.toHaveBeenCalled();
  });

  it('stays for now when V8 does not hand out its collector, and nobody hears of it', async () => {
    globalThis.gc = undefined;
    const asked = jest.spyOn(vm, 'runInNewContext').mockImplementation(() => { throw new ReferenceError('gc is not defined'); });
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    const { clearUnusedMemory } = load();
    clearUnusedMemory();
    await nextTurn();
    now.mockReturnValue(2_000);
    clearUnusedMemory();
    await nextTurn();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('is looked for once at a time, and again after a pause that is long against the work', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    let end!: () => void;
    const clearing = jest.fn(() => new Promise<never>((_resolve, reject) => { end = () => reject(new Error('stopped')); }));
    globalThis.gc = clearing as unknown as NodeJS.GCFunction;
    const { clearUnusedMemory } = load();
    const callsAt = (time: number) => {
      now.mockReturnValue(time);
      clearUnusedMemory();
      return clearing.mock.calls.length;
    };
    expect([callsAt(1_000), callsAt(1_100)]).toEqual([1, 1]);
    end();
    await nextTurn();
    expect([callsAt(1_200), callsAt(3_000)]).toEqual([1, 2]);
  });
});
