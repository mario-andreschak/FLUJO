import { handlePair } from '@/backend/services/fleet/protocol';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet peer protocol; links the installation, authenticated by the invite proof.

export const dynamic = 'force-dynamic';

/** POST /api/fleet/protocol/pair `FleetPairRequest` -> `FleetPairResponse`: another machine links with an invite of this one. */
export async function POST(request: Request): Promise<Response> {
  return handlePair(request);
}
