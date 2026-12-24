import type { ClosedOriginalOwnerSteps, OriginalOwnerBook, OriginalOwnerStep } from './types';

const root = globalThis as typeof globalThis & { __flujoOriginalOwnerLiveSteps?: Set<string> };
/** Model sends and Native runs that this process is still working on. */
export const liveSteps = root.__flujoOriginalOwnerLiveSteps ??= new Set<string>();

const isFinished = (step: OriginalOwnerStep) => ['completed', 'rejected', 'aborted'].includes(step.state);
/** It may already have had an effect, and nothing that still runs can say which one. */
export function isUncertain(step: OriginalOwnerStep): boolean {
  return step.state === 'unknown' || step.state === 'sending' && !liveSteps.has(step.nativeRunId ?? step.id);
}

/** Output tokens a send counts for: the reported number, or else all it was allowed. */
function reservedOutput(step: OriginalOwnerStep): number | null {
  if (!step.senderId) return 0;
  return (step.state === 'completed' ? step.usage?.outputTokens : undefined) ?? step.maxOutputTokens ?? null;
}
const add = (left: number | null, right: number | null) => left === null || right === null ? null : left + right;

function closedSteps(book: OriginalOwnerBook, enrollmentId: string): ClosedOriginalOwnerSteps {
  return (book.closed ??= {})[enrollmentId] ??= { modelSteps: 0, outputTokens: 0 };
}

/** Budget used by the closed and the open sends of one grant; null when a send without a limit did not report its output. */
export function usedBudget(book: OriginalOwnerBook, enrollmentId: string, except?: string) {
  const { modelSteps, outputTokens } = book.closed?.[enrollmentId] ?? { modelSteps: 0, outputTokens: 0 };
  const open = book.steps.filter(step => step.kind === 'model' && step.enrollmentId === enrollmentId && step.id !== except);
  return { modelSteps: modelSteps + open.length, outputTokens: open.map(reservedOutput).reduce(add, outputTokens) };
}

/** A goal reserves a new dispatch for every round, so an earlier run never comes back once the next one is claimed. */
export function startRun(book: OriginalOwnerBook, enrollmentId: string, runId: string): void {
  const closed = closedSteps(book, enrollmentId);
  if (closed.run?.id === runId) return;
  closed.run = { id: runId, admitted: false, spent: [] };
  for (const step of book.steps) {
    if (step.enrollmentId === enrollmentId && step.originalRunId !== runId && step.state === 'issued') step.state = 'aborted';
  }
}

export function wasAdmitted(book: OriginalOwnerBook, enrollmentId: string, runId: string): boolean {
  const run = book.closed?.[enrollmentId]?.run;
  return run?.id === runId && run.admitted;
}

export function wasSpent(book: OriginalOwnerBook, enrollmentId: string, runId: string, nodeId: string, ordinal: number): boolean {
  const run = book.closed?.[enrollmentId]?.run;
  return run?.id === runId && run.spent.some(([node, first, last]) => node === nodeId && first <= ordinal && ordinal <= last);
}

/** Takes finished entries out of the record. The budget and the call-sites they spent stay counted. */
export function closeSteps(book: OriginalOwnerBook, isClosed: (step: OriginalOwnerStep) => boolean = isFinished): void {
  for (const step of book.steps) {
    if (!isClosed(step)) continue;
    const closed = closedSteps(book, step.enrollmentId);
    const run = closed.run?.id === step.originalRunId ? closed.run : undefined;
    if (step.kind === 'native' && run) run.admitted = true;
    if (step.kind !== 'model') continue;
    closed.modelSteps += 1;
    closed.outputTokens = add(closed.outputTokens, reservedOutput(step));
    if (!run || step.nodeId === undefined || step.ordinal === undefined) continue;
    const { nodeId, ordinal } = step;
    const before = run.spent.find(([node, , last]) => node === nodeId && last === ordinal - 1);
    const after = run.spent.find(([node, first]) => node === nodeId && first === ordinal + 1);
    if (before) before[2] = after ? after[2] : ordinal; else if (after) after[1] = ordinal; else run.spent.push([nodeId, ordinal, ordinal]);
    if (before && after) run.spent.splice(run.spent.indexOf(after), 1);
  }
  book.steps = book.steps.filter(step => !isClosed(step));
}
