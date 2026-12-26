import type { FleetErrorText } from '@/shared/fleetModels';
import type { FleetProblem } from '@/shared/types/fleet';

/** A Fleet model that could not answer: `message` in English for programs, `text` for the person's language. */
export class FleetModelError extends Error {
  constructor(
    message: string, readonly text: FleetErrorText, readonly status?: number, readonly code = 'fleet_model_failed',
    /** That machine surely never got the request. */
    readonly isUndelivered = false,
    readonly problem?: FleetProblem,
  ) {
    super(message);
    this.name = 'FleetModelError';
  }
}

const UNFINISHED = {
  'cut-off': (machine: string) => `The connection to ${machine} broke in the middle of the answer, and the older FLUJO there cannot tell what became of it. Look on ${machine} what was done, then ask again.`,
  'run-gone': (machine: string) => `${machine} no longer knows this run, for example because its chat was deleted there. Look on ${machine} what was done, then ask again.`,
  'stopped-there': (machine: string) => `The run was stopped on ${machine} before it answered. Ask again to get its answer.`,
  'waits-there': (machine: string) => `The run on ${machine} waits for an answer there. Open its chat on ${machine} and answer, then ask again.`,
};

/** Half an answer. Only the person can say how it goes on. */
export function unfinishedRun(code: keyof typeof UNFINISHED, machine: { id: string; name: string }): FleetModelError {
  return new FleetModelError(UNFINISHED[code](machine.name), { code, machineId: machine.id, machineName: machine.name }, 409, `fleet_${code.replace('-', '_')}`);
}
