import { handleCard } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; the public card of this installation, no secrets.

export const dynamic = 'force-dynamic';

/**
 * GET /api/fleet/protocol/card -> `FleetChallengedCard`: this machine's public, self-signed card. With
 * `?challenge=<nonce>&address=<origin>` it also signs the nonce and the address the caller used.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCard(request);
}
