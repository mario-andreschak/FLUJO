import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';

/** Linked-machine-started work may not reach outside A2A agents through this machine. */
export function linkedA2AWorkRefusal(): string | null {
  const machine = linkedMachineCaller();
  return machine
    ? `The linked machine ${machine} started this work, so it cannot use this machine's outside A2A agents. Ask the person on this machine to do it.`
    : null;
}
