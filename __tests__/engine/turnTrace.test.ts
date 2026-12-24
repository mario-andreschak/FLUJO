/**
 * Opt-in flow-turn timing (issue #1404). Off by default: every helper must call
 * straight through. On (FLUJO_TURN_TRACE_FILE at module load): spans and marks
 * of one request are written as one JSON line, after the last holder (such as a
 * streamed background run) released the trace.
 */
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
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
  afterEach(() => { jest.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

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

  it('rotates trace files and keeps their total within the machine-scaled budget', async () => {
    const file = path.join(directory, 'trace.jsonl');
    const trace = loadWithTraceFile(file);
    trace._setTurnTraceLimitsForTests({ budgetBytes: 4_096, segmentBytes: 300 });
    for (let index = 0; index < 20; index += 1) {
      await trace.withTurnTrace(`request-${index}-${'x'.repeat(120)}`, async () => undefined);
    }
    await trace.flushTurnTraces();

    const files = (await import('node:fs/promises')).readdir(directory);
    const names = await files;
    expect(names.some(name => name.startsWith('trace.jsonl.'))).toBe(true);
    const sizes = await Promise.all(names.map(async name => (await (await import('node:fs/promises')).stat(path.join(directory, name))).size));
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(4_096);
  });

  it('shows a warning after a trace write fails and clears it after the next successful write', async () => {
    const missing = path.join(directory, 'missing');
    const file = path.join(missing, 'trace.jsonl');
    const trace = loadWithTraceFile(file);
    await trace.withTurnTrace('fails to write', async () => undefined);
    await trace.flushTurnTraces();
    expect(trace.getTurnTraceStatus()).toEqual({ enabled: true, warning: 'write' });

    await (await import('node:fs/promises')).mkdir(missing);
    await trace.withTurnTrace('writes now', async () => undefined);
    await trace.flushTurnTraces();
    expect(trace.getTurnTraceStatus()).toEqual({ enabled: true });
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
