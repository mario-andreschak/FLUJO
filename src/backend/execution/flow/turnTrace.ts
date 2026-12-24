import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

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

interface TraceHealth {
  warning?: 'write';
}

const traceFile = process.env.FLUJO_TURN_TRACE_FILE?.trim() || undefined;
const MAX_ENTRIES = 5_000;

declare global {
  var __flujoTurnTraceStore: AsyncLocalStorage<TurnTrace> | undefined;
  var __flujoTurnTraceHealth: TraceHealth | undefined;
}

const store = traceFile
  ? (globalThis.__flujoTurnTraceStore ??= new AsyncLocalStorage<TurnTrace>())
  : undefined;
const health = globalThis.__flujoTurnTraceHealth ??= {};
let testLimits: { budgetBytes: number; segmentBytes: number } | undefined;

export function isTurnTraceEnabled(): boolean {
  return store !== undefined;
}

export function getTurnTraceStatus(): { enabled: boolean; warning?: 'write' } {
  return { enabled: isTurnTraceEnabled(), ...(health.warning ? { warning: health.warning } : {}) };
}

export function _setTurnTraceLimitsForTests(limits: { budgetBytes: number; segmentBytes: number } | undefined): void {
  testLimits = limits;
}

async function limits(lineBytes: number): Promise<{ budgetBytes: number; segmentBytes: number }> {
  if (testLimits) return testLimits;
  const parent = path.dirname(traceFile!);
  const disk = await fs.statfs(parent);
  const freeBytes = Number(disk.bavail) * Number(disk.bsize);
  const budgetBytes = Math.max(lineBytes, Math.min(Math.floor(os.totalmem() / 64), Math.floor(freeBytes / 100)));
  const segmentBytes = Math.max(lineBytes, Math.floor(budgetBytes / Math.max(2, os.cpus().length)));
  return { budgetBytes, segmentBytes };
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

async function rotateIfNeeded(lineBytes: number, segmentBytes: number): Promise<void> {
  let stats;
  try {
    stats = await fs.stat(traceFile!);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stats.isFile()) throw Object.assign(new Error('The turn trace path is not a file.'), { code: 'EISDIR' });
  if (stats.size === 0) return;
  if (stats.size + lineBytes <= segmentBytes && day(stats.mtimeMs) === day(Date.now())) return;
  const rotated = `${traceFile}.${day(stats.mtimeMs)}-${randomUUID()}.jsonl`;
  await fs.rename(traceFile!, rotated);
}

async function trimRotatedFiles(budgetBytes: number): Promise<void> {
  const parent = path.dirname(traceFile!);
  const base = path.basename(traceFile!);
  const names = await fs.readdir(parent);
  const candidates = await Promise.all(names
    .filter(name => name === base || (name.startsWith(`${base}.`) && name.endsWith('.jsonl')))
    .map(async name => {
      const file = path.join(parent, name);
      const stats = await fs.stat(file);
      return { file, active: name === base, size: stats.size, mtimeMs: stats.mtimeMs };
    }));
  let total = candidates.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of candidates.filter(candidate => !candidate.active).sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= budgetBytes) break;
    await fs.rm(entry.file, { force: true });
    total -= entry.size;
  }
}

async function appendTrace(line: string): Promise<void> {
  try {
    const size = Buffer.byteLength(line);
    const cap = await limits(size);
    await rotateIfNeeded(size, cap.segmentBytes);
    await fs.appendFile(traceFile!, line);
    await trimRotatedFiles(cap.budgetBytes);
    health.warning = undefined;
  } catch {
    health.warning = 'write';
  }
}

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
  pendingWrite = pendingWrite.then(() => appendTrace(line));
}

export function flushTurnTraces(): Promise<void> {
  return pendingWrite;
}

function release(trace: TurnTrace): void {
  trace.holders -= 1;
  if (trace.holders <= 0) write(trace);
}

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

export function traceSpan<T>(name: string, task: () => Promise<T>): Promise<T> {
  const trace = store?.getStore();
  if (!trace || trace.written) return task();
  const start = performance.now() - trace.origin;
  return task().finally(() => record(trace, name, start));
}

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

export function traceMark(name: string): void {
  const trace = store?.getStore();
  if (!trace || trace.written || trace.marks.length >= MAX_ENTRIES) return;
  trace.marks.push({ name, at: Math.round((performance.now() - trace.origin) * 10) / 10 });
}
