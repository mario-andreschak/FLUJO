import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';

export function callerIdForA2ARequest(request: NextRequest): string {
  const fleetCaller = linkedMachineCaller();
  if (fleetCaller) return `fleet:${fleetCaller}`;
  const principal = currentAccountPrincipal();
  if (principal) return `account:${principal.userId}`;
  const authorization = request.headers.get('authorization')?.trim();
  if (authorization) {
    return `bearer:${createHash('sha256').update(authorization).digest('hex')}`;
  }
  return 'local-owner';
}

/** Linked-machine-started work may not reach outside A2A agents through this machine. */
export function linkedA2AWorkRefusal(): string | null {
  const machine = linkedMachineCaller();
  return machine
    ? `The connected machine ${machine} started this work, so it cannot use this machine's outside A2A agents. Ask the person on this machine to do it.`
    : null;
}
