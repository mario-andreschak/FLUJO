import { handleInbox } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; every call is authenticated by the caller's signature.

export const dynamic = 'force-dynamic';

/** GET /api/fleet/protocol/inbox (signed): the open line, as server-sent events, a machine that cannot be called keeps here. */
export async function GET(request: Request): Promise<Response> {
  return handleInbox(request);
}
