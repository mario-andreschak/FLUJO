import type { FleetScope } from '@/shared/types/fleet';

/** Owner: #1883 (fleet core). */
export interface FleetPrincipal {
  /** The linked machine the call came from. */
  peerId: string;
  scopes: FleetScope[];
}

/**
 * The verified fleet principal of a request that a linked machine made through `/api/fleet/protocol/rpc`
 * (the loopback call carries `X-Flujo-Fleet-Internal`), or null for an ordinary local request.
 */
export async function readFleetPrincipal(request: Request): Promise<FleetPrincipal | null> {
  void request;
  return null;
}
