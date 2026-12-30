/**
 * Opt-in flow-turn timing (issue #1404). Off by default: every helper must call
 * straight through. On (FLUJO_TURN_TRACE_FILE at module load): spans and marks
 * of one request are written as one JSON line, after the last holder (such as a
 * streamed background run) released the trace.
 */
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

type TurnTraceModule = typeof import('@/backend/execution/flow/turnTrace');

function loadWithTraceFile(file: string | undefined): TurnTraceModule {
  const previous = process.env.FLUJO_TURN_TRACE_FILE;
  if (file === undefined) delete process.env.FLUJO_TURN_TRACE_FILE;
  else process.env.FLUJO_TURN_TRACE_FILE = file;
  let loaded!: TurnTraceModule;
  try {
    jest.isolateModules(() => { loaded = require('@/backend/execution/flow/turnTrace'); });
  } finally {
    if (previous === undefined) delete process.env.FLUJO_TURN_TRACE_FILE;
    else process.env.FLUJO_TURN_TRACE_FILE = previous;
    delete globalThis.__flujoTurnTraceStore;
  }
  return loaded;
}

describe('turnTrace', () => {
  let directory: string;
  beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), 'flujo-turn-trace-')); });
  afterEach(() => { jest.restoreAllMocks(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

  it('is a pure pass-through when no trace file is configured', async () => {
    const trace = loadWithTraceFile(undefined);
    expect(trace.isTurnTraceEnabled()).toBe(false);
    const pending = Promise.resolve(42);
    // The very same promise comes back: no wrapper, no extra tick.
    expect(trace.traceSpan('step', () => pending)).toBe(pending);
    expect(trace.traceSpanSync('sync', () => 'value')).toBe('value');
    expect(() => trace.traceMark('mark')).not.toThrow();
    expect(trace.holdTurnTrace()).toEqual(expect.any(Function));
    await expect(trace.withTurnTrace('request', async () => 'done')).resolves.toBe('done');
    const rejection = new Error('kept');
    await expect(trace.traceSpan('fails', () => Promise.reject(rejection))).rejects.toBe(rejection);
  });

  it('goes on in a new file once its share of the disk is used, and keeps one earlier file', async () => {
    const file = path.join(directory, 'trace.jsonl');
    const trace = loadWithTraceFile(file);
    jest.spyOn(fs, 'statfs').mockResolvedValue({ bavail: 100, bsize: 4_096 } as Awaited<ReturnType<typeof fs.statfs>>);
    for (let index = 0; index < 60; index += 1) {
      await trace.withTurnTrace(`request-${index}-${'x'.repeat(120)}`, async () => undefined);
    }
    await trace.flushTurnTraces();

    expect((await fs.readdir(directory)).sort()).toEqual(['trace.jsonl', 'trace.jsonl.1']);
    const sizes = await Promise.all(['', '.1'].map(async end => (await fs.stat(file + end)).size));
    expect(sizes[0] + sizes[1]).toBeLessThanOrEqual(4_096);
    expect(await fs.readFile(file, 'utf8')).toContain('request-59-');
  });

  it('says so while a trace cannot be written, until the next one that can', async () => {
    const missing = path.join(directory, 'missing');
    const trace = loadWithTraceFile(path.join(missing, 'trace.jsonl'));
    await trace.withTurnTrace('fails to write', async () => undefined);
    await trace.flushTurnTraces();
    expect(trace.isTurnTraceNotWritten()).toBe(true);

    await fs.mkdir(missing);
    await trace.withTurnTrace('writes now', async () => undefined);
    await trace.flushTurnTraces();
    expect(trace.isTurnTraceNotWritten()).toBe(false);
  });

  it('writes one line per request with spans, marks and outlived holders', async () => {
    const file = path.join(directory, 'trace.jsonl');
    const trace = loadWithTraceFile(file);
    expect(trace.isTurnTraceEnabled()).toBe(true);

    let clockOffset = 0;
    const now = performance.now.bind(performance);
    jest.spyOn(performance, 'now').mockImplementation(() => now() + clockOffset);
    let release!: () => void;
    const result = await trace.withTurnTrace('chat.completions', async () => {
      trace.traceMark('route.handler');
      // The span's clock moves 5 ms while it runs.
      await trace.traceSpan('persist.snapshot', async () => { clockOffset += 5; });
      trace.traceSpanSync('sync.step', () => undefined);
      await expect(trace.traceSpan('fails', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      // A streamed run keeps the trace open after the handler returned.
      release = trace.holdTurnTrace();
      return 'response';
    });
    expect(result).toBe('response');
    expect(existsSync(file)).toBe(false);

    await trace.withTurnTrace('chat.completions', async () => undefined); // an unrelated request
    const background = trace.traceSpan('late.write', async () => undefined);
    await background; // outside any trace: not recorded
    release();
    release(); // idempotent
    await trace.flushTurnTraces();

    const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(2);
    const turn = lines.find(line => line.spans.length > 0)!;
    expect(turn.label).toBe('chat.completions');
    expect(turn.marks).toEqual([{ name: 'route.handler', at: expect.any(Number) }]);
    expect(turn.spans.map((span: { name: string }) => span.name)).toEqual(['persist.snapshot', 'sync.step', 'fails']);
    const persist = turn.spans[0];
    expect(persist.end - persist.start).toBeGreaterThanOrEqual(3);
  });
});
