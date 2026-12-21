import { handleRpc } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; every call is authenticated by the caller's signature.

export const dynamic = 'force-dynamic';

/**
 * POST /api/fleet/protocol/rpc `FleetRpcRequest` (signed): a linked machine's call, run against this FLUJO over
 * loopback and streamed back, or passed on to a machine that keeps its open line here (`relayTo`).
 */
export async function POST(request: Request): Promise<Response> {
  return handleRpc(request);
}
