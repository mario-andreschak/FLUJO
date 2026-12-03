import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelCaller } from './types';

/** The caller of one flow run, while that run lasts. */
interface FlowRunCaller { caller?: ModelCaller; ended: boolean }

/** One store for every copy of this file Next.js loads in the process. */
const runtime = globalThis as typeof globalThis & { __flujoFlowRunCaller?: AsyncLocalStorage<FlowRunCaller> };
const flowRunCallers = runtime.__flujoFlowRunCaller ??= new AsyncLocalStorage<FlowRunCaller>();

/** Runs one flow run. Its model calls serve the caller `setFlowRunCaller` names once the run knows it. */
export async function withFlowRunCaller<T>(task: () => Promise<T>): Promise<T> {
  const run: FlowRunCaller = { ended: false };
  try {
    return await flowRunCallers.run(run, task);
  } finally {
    run.ended = true;
  }
}

/** Names who the current flow run serves, once it has read who started it. */
export function setFlowRunCaller(caller: ModelCaller | undefined): void {
  const run = flowRunCallers.getStore();
  if (run && !run.ended) run.caller = caller;
}

/**
 * Who a model call serves: its own `caller`, else the caller of the flow run
 * it belongs to, else FLUJO itself. Work a run leaves behind after it ended
 * no longer counts as that run's.
 */
export function modelCallerOf(input: { caller?: ModelCaller }): ModelCaller {
  if (input.caller) return input.caller;
  const run = flowRunCallers.getStore();
  return run && !run.ended && run.caller ? run.caller : 'flujo';
}
