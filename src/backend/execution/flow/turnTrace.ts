import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

/**
 * Opt-in timing of one flow turn (issue #1404).
 *
 * Off unless FLUJO_TURN_TRACE_FILE names a file when the server starts. Then
 * each traced request appends one JSON line with its named spans and marks,
 * relative to the request start. scripts/flow-turn-benchmark.mjs reads it.
 * A file that got its share of the disk goes on as `<file>.1`, in place of
 * the one before it, so the traces never fill the disk.
 * When off, every helper calls straight through: no async context, no clock
 * reads and no allocation beyond the call itself.
 */

interface TraceSpan { name: string; start: number; end: number }
interface TraceMark { name: string; at: number }
interface TurnTrace {
  label: string;
  origin: number;
  startedAt: number;
  spans: TraceSpan[];
  marks: TraceMark[];
  holders: number;
  written: boolean;
}

const traceFile = process.env.FLUJO_TURN_TRACE_FILE?.trim() || undefined;
const MAX_ENTRIES = 5_000;

declare global {
  var __flujoTurnTraceStore: AsyncLocalStorage<TurnTrace> | undefined;
  var __flujoTurnTraceNotWritten: boolean | undefined;
}

// Several Next bundles may load this module; they must share one store.
const store = traceFile
  ? (globalThis.__flujoTurnTraceStore ??= new AsyncLocalStorage<TurnTrace>())
  : undefined;

export function isTurnTraceEnabled(): boolean {
  return store !== undefined;
}

/** True from a line that could not be written until the next one that could. */
export function isTurnTraceNotWritten(): boolean {
  return globalThis.__flujoTurnTraceNotWritten === true;
}

function setNotWritten(notWritten: boolean): void {
  if (isTurnTraceNotWritten() === notWritten) return;
  globalThis.__flujoTurnTraceNotWritten = notWritten;
  tellChangeEverywhere('saving');
}

/** Both files together take at most 1 % of the free disk, and less on a small machine. */
async function moveOnWhenFull(file: string, bytes: number): Promise<void> {
  const { size } = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return { size: 0 };
    throw error;
  });
  if (!size) return;
  const disk = await fs.statfs(path.dirname(file));
  const budget = Math.min(os.totalmem() / 64, disk.bavail * disk.bsize / 100);
  if (size + bytes > budget / 2) await fs.rename(file, `${file}.1`);
}

// Diagnostics never affect a turn.
async function appendLine(file: string, line: string): Promise<void> {
  try {
    await moveOnWhenFull(file, Buffer.byteLength(line));
    await fs.appendFile(file, line);
    setNotWritten(false);
  } catch {
    setNotWritten(true);
  }
}

// Lines are appended one after another, in the order the traces finished.
let pendingWrite: Promise<void> = Promise.resolve();

function write(trace: TurnTrace): void {
  if (trace.written || !traceFile) return;
  trace.written = true;
  const line = `${JSON.stringify({
    label: trace.label,
    startedAt: trace.startedAt,
    durationMs: Math.round((performance.now() - trace.origin) * 10) / 10,
    spans: trace.spans,
    marks: trace.marks,
  })}\n`;
  const file = traceFile;
  pendingWrite = pendingWrite.then(() => appendLine(file, line));
}

/** Resolves once every finished trace is on disk. */
export function flushTurnTraces(): Promise<void> {
  return pendingWrite;
}

function release(trace: TurnTrace): void {
  trace.holders -= 1;
  if (trace.holders <= 0) write(trace);
}

/** Run one request inside a new trace. The trace is written when every holder released it. */
export async function withTurnTrace<T>(label: string, task: () => Promise<T>): Promise<T> {
  if (!store) return task();
  const trace: TurnTrace = {
    label, origin: performance.now(), startedAt: Date.now(), spans: [], marks: [], holders: 1, written: false,
  };
  try {
    return await store.run(trace, task);
  } finally {
    release(trace);
  }
}

/**
 * Keep the current trace open for work that outlives the request handler, such
 * as a streamed run. Returns the release function (a no-op when tracing is off).
 */
export function holdTurnTrace(): () => void {
  const trace = store?.getStore();
  if (!trace || trace.written) return () => undefined;
  trace.holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release(trace);
  };
}

function record(trace: TurnTrace, name: string, start: number): void {
  if (trace.spans.length >= MAX_ENTRIES) return;
  const end = performance.now() - trace.origin;
  trace.spans.push({ name, start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 });
}

/** Time an async step under `name`. Calls straight through when tracing is off. */
export function traceSpan<T>(name: string, task: () => Promise<T>): Promise<T> {
  const trace = store?.getStore();
  if (!trace || trace.written) return task();
  const start = performance.now() - trace.origin;
  return task().finally(() => record(trace, name, start));
}

/** Time a synchronous step under `name`. */
export function traceSpanSync<T>(name: string, task: () => T): T {
  const trace = store?.getStore();
  if (!trace || trace.written) return task();
  const start = performance.now() - trace.origin;
  try {
    return task();
  } finally {
    record(trace, name, start);
  }
}

/** Note that the turn reached a point, relative to the request start. */
export function traceMark(name: string): void {
  const trace = store?.getStore();
  if (!trace || trace.written || trace.marks.length >= MAX_ENTRIES) return;
  trace.marks.push({ name, at: Math.round((performance.now() - trace.origin) * 10) / 10 });
}
