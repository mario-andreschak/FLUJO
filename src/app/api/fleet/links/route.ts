import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetReadDenied, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { fingerprint, getThisMachine } from '@/backend/services/fleet/identity';
import { noteRenamed } from '@/backend/services/fleet/introductions';
import { linkWithInvite, listLinks } from '@/backend/services/fleet/links';
import type { FleetLinkResult, FleetScope } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet links belong to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

/** GET /api/fleet/links -> `{ links: FleetLinkRecord[] }` (active links). */
async function GET_handler(request: Request): Promise<Response> {
  const denied = await fleetReadDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    return fleetAnswer({ links: await listLinks() });
  } catch (error) {
    return fleetFailure(error);
  }
}

/**
 * POST /api/fleet/links `FleetLinkRequest` -> `FleetLinkResult`: links with the machine that created the invite.
 * Both machines then show the same four words (`fingerprint`). A name given here becomes the machine's own name too
 * when this FLUJO may change settings there (introductions.ts).
 */
async function POST_handler(request: Request): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  const { invite, name, scopes } = body.value;
  try {
    if (typeof invite !== 'string' || invite.trim() === '') throw FleetError.of('INVALID_REQUEST', 'Paste the invite link from the other machine.');
    if (name !== undefined && typeof name !== 'string') throw FleetError.of('INVALID_REQUEST', 'The name is text.');
    const link = await linkWithInvite({
      invite: invite.trim(),
      ...(typeof name === 'string' ? { name } : {}),
      ...(scopes !== undefined ? { scopes: scopes as FleetScope[] } : {}),
    });
    if (link.localName) await noteRenamed(link.machineId, link.localName);
    const me = await getThisMachine();
    const result: FleetLinkResult = {
      link,
      fingerprint: fingerprint(me.card.publicKey, link.card.publicKey),
      inviteFingerprint: fingerprint(link.card.publicKey),
    };
    return fleetAnswer(result, 201);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
