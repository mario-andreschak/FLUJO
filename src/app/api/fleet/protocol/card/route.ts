import { handleCard } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; the public card of this installation, no secrets.

export const dynamic = 'force-dynamic';

/** GET /api/fleet/protocol/card -> `SignedFleetMachineCard`: this machine's public, self-signed card. */
export async function GET(request: Request): Promise<Response> {
  void request;
  return handleCard();
}
