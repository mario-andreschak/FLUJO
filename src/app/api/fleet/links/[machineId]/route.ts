import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetBody, fleetFailure, fleetWriteDenied } from '@/app/api/fleet/_access';
import { FleetError } from '@/backend/services/fleet/errors';
import { isMachineId } from '@/backend/services/fleet/identity';
import { noteRenamed } from '@/backend/services/fleet/introductions';
import { unlink, updateLink } from '@/backend/services/fleet/links';
import { forgetFleetDescriptions } from '@/backend/services/fleet/overview';
import { saveFollowedFleetModelNames } from '@/backend/services/fleet/fleetModelNames';
import { FLEET_SCOPES, type FleetScope } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

// FLUJO_INSTALLATION_WIDE_ROUTE: fleet links belong to the installation, never to a workspace.

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ machineId: string }> };

async function machineIdOf(context: RouteContext): Promise<string> {
  const { machineId } = await context.params;
  if (!isMachineId(machineId)) throw FleetError.of('INVALID_REQUEST', 'That is not a machine id.', { detail: String(machineId).slice(0, 80) });
  return machineId;
}

/**
 * PATCH /api/fleet/links/[machineId] `FleetLinkPatch` -> `{ link }`: the name shown here, and what that machine may
 * do here (`scopesGranted`). Narrowing takes effect on its next request and ends its open streams. A new name also
 * becomes the machine's own name when this FLUJO may change settings there (introductions.ts).
 */
async function PATCH_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await fleetBody(request);
  if (!body.ok) return body.response;
  const { name, scopesGranted } = body.value;
  try {
    const machineId = await machineIdOf(context);
    if (name !== undefined && (typeof name !== 'string' || name.trim().length > 64)) {
      throw FleetError.of('INVALID_REQUEST', 'A machine name is text of at most 64 characters.');
    }
    if (scopesGranted !== undefined && (!Array.isArray(scopesGranted)
      || scopesGranted.some(scope => !(FLEET_SCOPES as readonly unknown[]).includes(scope)))) {
      throw FleetError.of('INVALID_REQUEST', `Scopes are a list of: ${FLEET_SCOPES.join(', ')}.`);
    }
    const link = await updateLink(machineId, current => {
      const next = { ...current };
      if (typeof name === 'string') {
        if (name.trim()) next.localName = name.trim();
        else delete next.localName;
      }
      if (Array.isArray(scopesGranted)) next.scopesGranted = [...new Set(scopesGranted as FleetScope[])];
      return next;
    });
    forgetFleetDescriptions(machineId);
    if (typeof name === 'string') {
      await noteRenamed(machineId, name.trim() || undefined);
      void saveFollowedFleetModelNames();
    }
    return fleetAnswer({ link });
  } catch (error) {
    return fleetFailure(error);
  }
}

/**
 * DELETE /api/fleet/links/[machineId] -> `FleetUnlinkResult`: removes the link here (always) and tells the other
 * machine (a few seconds at most; `peerTold` says whether it heard).
 */
async function DELETE_handler(request: Request, context: RouteContext): Promise<Response> {
  const denied = await fleetWriteDenied(request);
  if (denied) return denied;
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const machineId = await machineIdOf(context);
    const result = await unlink(machineId);
    forgetFleetDescriptions(machineId);
    return fleetAnswer(result);
  } catch (error) {
    return fleetFailure(error);
  }
}

export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
