import { handleReply } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; every call is authenticated by the caller's signature.

export const dynamic = 'force-dynamic';

/** POST /api/fleet/protocol/reply `{ chunks: FleetRpcReplyChunk[] }` (signed): pieces of answers to calls sent through an open line. */
export async function POST(request: Request): Promise<Response> {
  return handleReply(request);
}
