import type { FileHandle } from 'node:fs/promises';
import { z } from 'zod';
import { observeSdkRequest } from '@/backend/services/model/adapters/types';
import { runWithWorkspace } from '@/utils/workspace';
import { closeArchiveWriteHandle, estimateArchivePayload, getArchiveWritePressure,
  MODEL_TURN_ARCHIVE_WRITE_LIMITS, ModelTurnArchiveMemoryError, reserveArchiveSnapshot,
  settleArchiveWrites, withArchiveWriteMemory, recheckArchiveWriteMemory } from '@/backend/execution/flow/modelTurnArchiveWriteBudget';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe('archive write allocation ownership', () => {
  afterEach(() => {
    jest.useRealTimers();
    expect(getArchiveWritePressure()).toMatchObject({ bytes: 0, writers: 0, quarantined: 0 });
  });

  it('charges repeated archive media data URLs once and does not double-count base64 alongside decoded bytes (#1812)', () => {
    const media = 'data:image/png;base64,' + 'A'.repeat(4_000_000);
    const single = estimateArchivePayload({ genericWire: [{ url: media }] }, true);
    const duplicated = estimateArchivePayload({
      genericWire: [{ url: media }],
      sdkRequest: [{ image_url: media }],
    }, true);
    // Decoded size (~3 MB) + small descriptor overhead, not 1.75x base64.
    expect(single).toBeLessThan(Math.ceil(media.length * 3 / 4) + 16_384);
    // Duplicated media across genericWire and sdkRequest only adds descriptor overhead.
    expect(duplicated - single).toBeLessThan(16_384);
    // Clone mode still reserves the full UTF-16 string copy for every occurrence.
    const cloneSingle = estimateArchivePayload({ genericWire: [{ url: media }] }, true, undefined, 'clone');
    expect(cloneSingle).toBeGreaterThanOrEqual(media.length * 2);
  });

  it('accounts for escaping and complete backing buffers before copying', () => {
    expect(estimateArchivePayload('\u0001')).toBeGreaterThan(estimateArchivePayload('a'));
    const buffer = new ArrayBuffer(4096);
    expect(estimateArchivePayload(new Uint8Array(buffer, 0, 1))).toBeGreaterThanOrEqual(4096);
  });

  it('keeps explicit byte scratch additive through payload rechecks', async () => {
    const scratch = 4 * 1024 * 1024;
    await withArchiveWriteMemory('small', async () => {
      expect(getArchiveWritePressure().bytes).toBe(scratch + estimateArchivePayload('small', true) * 4);
      recheckArchiveWriteMemory('larger payload');
      expect(getArchiveWritePressure().bytes).toBe(scratch + estimateArchivePayload('larger payload', true) * 4);
    }, 'owned-only', undefined, scratch);
    const entered = jest.fn(async () => undefined);
    await expect(withArchiveWriteMemory('small', entered, 'owned-only', undefined, MODEL_TURN_ARCHIVE_WRITE_LIMITS.writeBytes))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT' });
    expect(entered).not.toHaveBeenCalled();
  });

  it('includes scratch inside the existing full-cap legacy schema reservation', async () => {
    await withArchiveWriteMemory({ schema: z.string() }, async () => {
      expect(getArchiveWritePressure().bytes).toBe(MODEL_TURN_ARCHIVE_WRITE_LIMITS.writeBytes);
      recheckArchiveWriteMemory({ schema: z.string() });
      expect(getArchiveWritePressure().bytes).toBe(MODEL_TURN_ARCHIVE_WRITE_LIMITS.writeBytes);
    }, 'legacy-unbounded', undefined, 1024);
  });

  it('refuses getters and proxies without running their callbacks', () => {
    const getter = jest.fn(() => 'private');
    const value = Object.defineProperty({}, 'content', { enumerable: true, get: getter });
    expect(() => estimateArchivePayload(value)).toThrow(ModelTurnArchiveMemoryError);
    const trap = jest.fn(() => []);
    expect(() => estimateArchivePayload(new Proxy({}, { ownKeys: trap }))).toThrow(ModelTurnArchiveMemoryError);
    expect(getter).not.toHaveBeenCalled();
    expect(trap).not.toHaveBeenCalled();
  });

  it('shares count admission across workspaces and never calls rejected clone factories', async () => {
    const gate = deferred();
    const entered = deferred();
    let active = 0;
    const writes = Array.from({ length: MODEL_TURN_ARCHIVE_WRITE_LIMITS.concurrentWrites }, (_, index) =>
      runWithWorkspace(`budget-${index}`, () => withArchiveWriteMemory('small', async () => {
        if (++active === MODEL_TURN_ARCHIVE_WRITE_LIMITS.concurrentWrites) entered.resolve();
        await gate.promise;
      })));
    const clone = jest.fn(async () => undefined);
    try {
      await entered.promise;
      await expect(runWithWorkspace('other-budget', () => withArchiveWriteMemory('small', clone)))
        .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY', status: 429 });
      expect(clone).not.toHaveBeenCalled();
      expect(getArchiveWritePressure().writers).toBe(4);
    } finally { gate.resolve(); await Promise.allSettled(writes); }
    await withArchiveWriteMemory('small', clone);
    expect(clone).toHaveBeenCalledTimes(1);
  });

  it('holds a canonical reservation through its lifetime and releases it idempotently', () => {
    const reservation = reserveArchiveSnapshot('history');
    const before = getArchiveWritePressure().bytes;
    reservation.grow(128);
    expect(getArchiveWritePressure().bytes).toBe(before + 128);
    reservation.release();
    reservation.release();
    expect(getArchiveWritePressure().bytes).toBe(0);
  });

  it('shares byte capacity between held snapshots and writes before entering a rejected factory', async () => {
    const held: ReturnType<typeof reserveArchiveSnapshot>[] = [];
    const clone = jest.fn(async () => undefined);
    try {
      for (let index = 0; index < 8; index++) {
        const before = getArchiveWritePressure().bytes;
        const reservation = reserveArchiveSnapshot('small');
        held.push(reservation);
        reservation.grow(MODEL_TURN_ARCHIVE_WRITE_LIMITS.snapshotBytes - (getArchiveWritePressure().bytes - before));
      }
      expect(getArchiveWritePressure().bytes).toBe(MODEL_TURN_ARCHIVE_WRITE_LIMITS.processBytes);
      await expect(withArchiveWriteMemory('small', clone)).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
      expect(clone).not.toHaveBeenCalled();
    } finally { for (const reservation of held) reservation.release(); }
    await withArchiveWriteMemory('small', clone);
    expect(clone).toHaveBeenCalledTimes(1);
  });

  it('rejects a sparse oversized clone input before entering the writer', async () => {
    const clone = jest.fn(async () => undefined);
    await expect(withArchiveWriteMemory(new Array(MODEL_TURN_ARCHIVE_WRITE_LIMITS.inspectedValues + 1), clone))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT', status: 413 });
    expect(clone).not.toHaveBeenCalled();
  });

  it('waits for pending sibling writes before exposing failure or recycling memory', async () => {
    const pending = deferred();
    const entered = deferred();
    const primary = new Error('actual writer task failed');
    let finished = false;
    const write = withArchiveWriteMemory('history', async () => {
      entered.resolve();
      await settleArchiveWrites([Promise.reject(primary), pending.promise]);
    });
    const observed = write.catch(error => { finished = true; return error; });
    try {
      await entered.promise;
      await Promise.resolve();
      expect(finished).toBe(false);
      expect(getArchiveWritePressure().writers).toBe(1);
      expect(getArchiveWritePressure().bytes).toBeGreaterThan(0);
    } finally { pending.resolve(); }
    expect(await observed).toBe(primary);
  });

  it('does not lend an original permit to reentrant or escaped async work', async () => {
    let escaped!: () => Promise<void>;
    const called = jest.fn(async () => undefined);
    await withArchiveWriteMemory('history', async () => {
      await expect(withArchiveWriteMemory('other', called)).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
      // Capture a callback bound to this scope through a pending promise.
      const gate = deferred();
      const late = gate.promise.then(() => withArchiveWriteMemory('late', called));
      escaped = async () => { gate.resolve(); await late; };
    });
    await expect(escaped()).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
    expect(called).not.toHaveBeenCalled();
  });

  it('surfaces unscoped ambiguous close as typed uncertainty without retrying a cached close promise', async () => {
    const close = jest.fn().mockRejectedValue(new Error('close failed'));
    await expect(closeArchiveWriteHandle({ close } as unknown as FileHandle))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_WRITE_CLEANUP' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reserves the same bytes for plain ASCII as for escaped and non-ASCII text, character by character', () => {
    // 2 UTF-16 bytes per character and 40 for quotes per string, then JSON and UTF-8 bytes per character.
    const perCharacter = (text: string) => estimateArchivePayload(text) - text.length * 2 - 40;
    expect(perCharacter('plain text 123 ~!')).toBe(17 * 3);
    expect(perCharacter('a"b\\c')).toBe(3 * 3 + 2 * 6);
    expect(perCharacter('\u0001\n')).toBe(18 + 6);
    expect(perCharacter('é漢🙂\ud800')).toBe(4 + 5 + 8 + 18);
    expect(perCharacter('\u007f')).toBe(3);
    expect(perCharacter('x'.repeat(100_000))).toBe(300_000);
  });

  it('charges repeated references for each serialization occurrence', () => {
    const shared = { text: 'retained'.repeat(100) };
    expect(estimateArchivePayload([shared, shared])).toBeGreaterThan(estimateArchivePayload([shared]) * 1.8);
  });

  it('propagates typed refusal through the SDK boundary with zero provider calls', async () => {
    const provider = jest.fn(async () => 'unexpected');
    await expect(observeSdkRequest({ onSdkRequest: async () => {
      throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_BUSY');
    } }, { adapter: 'openai', operation: 'chat.completions.create', request: {} }, provider))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
    expect(provider).not.toHaveBeenCalled();
    // Existing optional diagnostics remain best-effort.
    await observeSdkRequest({ onSdkRequest: async () => { throw new Error('optional diagnostic'); } },
      { adapter: 'openai', operation: 'chat.completions.create', request: {} }, provider);
    expect(provider).toHaveBeenCalledTimes(1);
  });
});


describe('ordinary archive writer waiting', () => {
  async function occupy() {
    const held = deferred(); const entered = deferred(); let count = 0;
    const writers = Array.from({ length: 4 }, () => withArchiveWriteMemory('small', async () => {
      if (++count === 4) entered.resolve(); await held.promise;
    }));
    await entered.promise;
    return { release: async () => { held.resolve(); await Promise.all(writers); } };
  }
  it('keeps a 600-request burst bounded to 512 queued references and aborts without any factory', async () => {
    const active = await occupy(); const abort = new AbortController(); const factory = jest.fn(async () => {});
    const requests = Array.from({ length: 600 }, () => withArchiveWriteMemory('small', factory, 'owned-only', { wait: true, signal: abort.signal }));
    const settled = Promise.allSettled(requests);
    try {
      expect(getArchiveWritePressure().writers).toBe(4);
      const queue = (globalThis as typeof globalThis & { __flujoArchiveWriteQueue: unknown[] }).__flujoArchiveWriteQueue;
      expect(queue).toHaveLength(512);
      abort.abort(new Error('cancelled batch'));
      const results = await settled;
      expect(results.filter(result => result.status === 'rejected')).toHaveLength(600);
      expect(factory).not.toHaveBeenCalled(); expect(queue).toHaveLength(0);
    } finally { await active.release(); }
    expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
  it('grants queued tasks FIFO in their own async context and releases their bytes', async () => {
    const active = await occupy(); const order: number[] = [];
    const writes = Array.from({ length: 12 }, (_, i) => withArchiveWriteMemory('small', async () => { order.push(i); }, 'owned-only', { wait: true }));
    await active.release(); await Promise.all(writes);
    expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
  it('expires a waiter without allowing a later factory after slots become free', async () => {
    const active = await occupy(); const factory = jest.fn(async () => {});
    try {
      await expect(withArchiveWriteMemory('small', factory, 'owned-only', { wait: true, timeoutMs: 1 })).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
    } finally { await active.release(); }
    expect(factory).not.toHaveBeenCalled(); expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
  it('waits for process byte capacity instead of refusing an opted-in writer', async () => {
    const held: ReturnType<typeof reserveArchiveSnapshot>[] = [];
    const factory = jest.fn(async () => undefined);
    try {
      for (let index = 0; index < 8; index++) {
        const before = getArchiveWritePressure().bytes;
        const reservation = reserveArchiveSnapshot('small');
        held.push(reservation);
        reservation.grow(MODEL_TURN_ARCHIVE_WRITE_LIMITS.snapshotBytes - (getArchiveWritePressure().bytes - before));
      }
      expect(getArchiveWritePressure().bytes).toBe(MODEL_TURN_ARCHIVE_WRITE_LIMITS.processBytes);
      // Fail-fast callers still refuse; an opted-in writer queues without a byte hold.
      await expect(withArchiveWriteMemory('small', factory)).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
      const waiting = withArchiveWriteMemory('small', factory, 'owned-only', { wait: true });
      const later = withArchiveWriteMemory('small', factory, 'owned-only', { wait: true });
      await new Promise(resolve => setImmediate(resolve));
      expect(factory).not.toHaveBeenCalled();
      expect(getArchiveWritePressure().bytes).toBe(MODEL_TURN_ARCHIVE_WRITE_LIMITS.processBytes);
      held.pop()!.release();
      await Promise.all([waiting, later]);
      expect(factory).toHaveBeenCalledTimes(2);
    } finally { for (const reservation of held) reservation.release(); }
    expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
  it('expires a byte-capacity waiter as busy and refuses an over-limit write before queueing', async () => {
    const held: ReturnType<typeof reserveArchiveSnapshot>[] = [];
    const factory = jest.fn(async () => undefined);
    const queue = (globalThis as typeof globalThis & { __flujoArchiveWriteQueue: unknown[] }).__flujoArchiveWriteQueue;
    try {
      for (let index = 0; index < 8; index++) {
        const before = getArchiveWritePressure().bytes;
        const reservation = reserveArchiveSnapshot('small');
        held.push(reservation);
        reservation.grow(MODEL_TURN_ARCHIVE_WRITE_LIMITS.snapshotBytes - (getArchiveWritePressure().bytes - before));
      }
      await expect(withArchiveWriteMemory('small', factory, 'owned-only', { wait: true, timeoutMs: 1 }))
        .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_BUSY' });
      expect(queue).toHaveLength(0);
    } finally { for (const reservation of held) reservation.release(); }
    await expect(withArchiveWriteMemory('small', factory, 'owned-only', { wait: true }, MODEL_TURN_ARCHIVE_WRITE_LIMITS.writeBytes))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT' });
    expect(factory).not.toHaveBeenCalled();
    expect(queue).toHaveLength(0);
    expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
  it('rechecks payload expansion after waiting before invoking its clone factory', async () => {
    const active = await occupy(); const payload: unknown[] = []; const factory = jest.fn(async () => {});
    const queued = withArchiveWriteMemory(payload, factory, 'owned-only', { wait: true });
    const result = expect(queued).rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT' });
    payload.push(new Array(MODEL_TURN_ARCHIVE_WRITE_LIMITS.inspectedValues + 1));
    await active.release(); await result;
    expect(factory).not.toHaveBeenCalled(); expect(getArchiveWritePressure()).toMatchObject({ writers: 0, bytes: 0 });
  });
});
