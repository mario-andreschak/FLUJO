import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { previewInvite } from '@/backend/services/fleet/links';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet links belong to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

/**
 * POST /api/fleet/links/preview `{ invite }` -> `FleetLinkPreview`: the name, kind, version and four words of the
 * machine an invite leads to, read from its signed card at the invite's address. Nothing is linked and the invite
 * stays unused.
 */
async function POST_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  try {
    const { invite } = body.value;
    if (typeof invite !== 'string' || invite.trim() === '') throw FleetError.of('INVALID_REQUEST', 'Paste the invite link from the other machine.');
    return fleetAnswer(await previewInvite(invite.trim()));
  } catch (error) {
    return fleetFailure(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
