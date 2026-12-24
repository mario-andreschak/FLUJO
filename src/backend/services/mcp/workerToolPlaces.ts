import { machineFacts } from '@/backend/execution/flow/agentCapacityNow';
import { WorkPlaces } from '@/utils/workPlaces';

const shared = globalThis as typeof globalThis & { __flujoWorkerToolPlaces?: WorkPlaces };

/**
 * Tool calls of a FLUJO that works for another FLUJO which run at the same time, all runs together: one per processor,
 * and never fewer than the four that one answer of a model may start. The others wait for their turn before their
 * time limit starts, so a long line never turns into a failed call.
 */
export function workerToolPlaces(): WorkPlaces {
  return shared.__flujoWorkerToolPlaces ??= new WorkPlaces(() => Math.max(4, machineFacts().processors));
}
