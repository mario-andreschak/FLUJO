import type { FileHandle } from 'node:fs/promises';
import { z } from 'zod';
import { observeSdkRequest } from '@/backend/services/model/adapters/types';
import { runWithWorkspace } from '@/utils/workspace';
import { occupyEveryPlace } from '../helpers/occupyEveryPlace';
import { closeArchiveWriteHandle, estimateArchivePayload, getArchiveWritePressure,
  UNMEASURED_SCHEMA_BYTES, ModelTurnArchiveMemoryError, reserveArchiveSnapshot,
  settleArchiveWrites, withArchiveWriteMemory, recheckArchiveWriteMemory } from '@/backend/execution/flow/modelTurnArchiveWriteBudget';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const GIB = 1024 ** 3;

const occupy = () => occupyEveryPlace(held => withArchiveWriteMemory('small', () => held), () => getArchiveWritePressure().waiting);

describe('archive write allocation ownership', () => {
  afterEach(() => {
    jest.useRealTimers();
    expect(getArchiveWritePressure()).toEqual({ bytes: 0, writers: 0, waiting: 0 });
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
  });

  it('includes scratch inside the existing full-cap legacy schema reservation', async () => {
    await withArchiveWriteMemory({ schema: z.string() }, async () => {
      expect(getArchiveWritePressure().bytes).toBe(UNMEASURED_SCHEMA_BYTES);
      recheckArchiveWriteMemory({ schema: z.string() });
      expect(getArchiveWritePressure().bytes).toBe(UNMEASURED_SCHEMA_BYTES);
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

  it('waits for a place shared by all workspaces, and copies nothing before it is its turn', async () => {
    const active = await runWithWorkspace('budget', occupy);
    expect(active.places).toBeGreaterThanOrEqual(4);
    const clone = jest.fn(async () => undefined);
    const waiting = runWithWorkspace('other-budget', () => withArchiveWriteMemory('small', clone));
    try { await new Promise(resolve => setImmediate(resolve)); expect(clone).not.toHaveBeenCalled(); }
    finally { await active.release(); }
    await waiting;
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

  it('waits for the memory of the chats in use while others write, and goes ahead when nobody does', async () => {
    const snapshot = reserveArchiveSnapshot('small');
    const write = jest.fn(async () => undefined);
    const held = deferred();
    try {
      snapshot.grow(64 * GIB);
      await withArchiveWriteMemory('small', write);
      expect(write).toHaveBeenCalledTimes(1);
      const working = withArchiveWriteMemory('small', () => held.promise);
      const waiting = withArchiveWriteMemory('small', write);
      await new Promise(resolve => setImmediate(resolve));
      expect(write).toHaveBeenCalledTimes(1);
      snapshot.grow(-64 * GIB);
      await waiting;
      expect(write).toHaveBeenCalledTimes(2);
      held.resolve();
      await working;
    } finally { held.resolve(); snapshot.release(); }
  });

  it('writes a turn of any length and size', async () => {
    const clone = jest.fn(async () => undefined);
    const numbers = Array.from({ length: 300_000 }, (_, index) => index);
    await withArchiveWriteMemory([numbers, 'x'.repeat(40_000_000)], clone);
    await withArchiveWriteMemory('small', clone, 'owned-only', undefined, 64 * GIB);
    expect(clone).toHaveBeenCalledTimes(2);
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

  it('lets a write inside a write share its place', async () => {
    const active = await occupy();
    const nested = withArchiveWriteMemory('outer', () => withArchiveWriteMemory('inner', async () => 'done'));
    await active.release();
    await expect(nested).resolves.toBe('done');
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
      throw new ModelTurnArchiveMemoryError('MODEL_TURN_ARCHIVE_MEMORY_LIMIT');
    } }, { adapter: 'openai', operation: 'chat.completions.create', request: {} }, provider))
      .rejects.toMatchObject({ code: 'MODEL_TURN_ARCHIVE_MEMORY_LIMIT' });
    expect(provider).not.toHaveBeenCalled();
    // Existing optional diagnostics remain best-effort.
    await observeSdkRequest({ onSdkRequest: async () => { throw new Error('optional diagnostic'); } },
      { adapter: 'openai', operation: 'chat.completions.create', request: {} }, provider);
    expect(provider).toHaveBeenCalledTimes(1);
  });
});


describe('waiting for an archive writer', () => {
  it('keeps a burst of 5,000 writes in order without refusing one', async () => {
    const active = await occupy();
    const order: number[] = [];
    const writes = Array.from({ length: 5_000 }, (_, index) => withArchiveWriteMemory('small', async () => { order.push(index); }));
    await active.release();
    await Promise.all(writes);
    expect(order).toEqual(Array.from({ length: 5_000 }, (_, index) => index));
  });

  it('runs nothing for callers that left', async () => {
    const active = await occupy();
    const abort = new AbortController();
    const factory = jest.fn(async () => {});
    const reason = new Error('cancelled batch');
    const settled = Promise.allSettled(Array.from({ length: 600 }, () => withArchiveWriteMemory('small', factory, 'owned-only', abort.signal)));
    try {
      abort.abort(reason);
      expect((await settled).every(result => result.status === 'rejected' && result.reason === reason)).toBe(true);
    } finally { await active.release(); }
    expect(factory).not.toHaveBeenCalled();
  });

  it('counts what a payload grew to while it waited', async () => {
    const active = await occupy();
    const payload: string[] = [];
    let used = 0;
    const waiting = withArchiveWriteMemory(payload, async () => { used = getArchiveWritePressure().bytes; });
    payload.push('x'.repeat(1_000_000));
    await active.release();
    await waiting;
    expect(used).toBeGreaterThan(8_000_000);
  });
});
