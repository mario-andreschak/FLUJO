import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { createInvite } from '@/backend/services/fleet/links';
import type { FleetScope } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet invites link the whole installation, never one workspace.

export const dynamic = 'force-dynamic';

/**
 * POST /api/fleet/invites `FleetInviteRequest` -> `FleetInvite`: a one-time invite (15 minutes) for another machine
 * to link with this one. The address defaults to this machine's first public address.
 */
async function POST_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  const { ttlMinutes, scopes, address } = body.value;
  try {
    return fleetAnswer(await createInvite({
      ...(typeof ttlMinutes === 'number' ? { ttlMinutes } : {}),
      ...(scopes !== undefined ? { scopes: scopes as FleetScope[] } : {}),
      ...(typeof address === 'string' ? { address } : {}),
    }), 201);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
