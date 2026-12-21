import { handleUnlink } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; every call is authenticated by the caller's signature.

export const dynamic = 'force-dynamic';

/** POST /api/fleet/protocol/unlink (signed): the other machine removed the link. */
export async function POST(request: Request): Promise<Response> {
  return handleUnlink(request);
}
