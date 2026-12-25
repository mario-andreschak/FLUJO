import { withWorkspaceRoute } from '@/app/api/_workspace';
import { checkMachineId, fleetRoute, readFleetBody } from '@/backend/services/fleet/answers';
import { copyToMachines, validateCopyRequest } from '@/backend/services/fleet/copy';
import { FleetError } from '@/backend/services/fleet/errors';
import { guardWrite } from '@/backend/services/fleet/machineRoutes';
import { createJsonEventStreamResponse } from '@/backend/utils/jsonEventStream';
import type { FleetMachineCopied } from '@/shared/types/fleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';

/**
 * POST `FleetMachinesCopyRequest`: what `/api/fleet/machines/[machineId]/copy` does, to several machines at the same
 * time. Answers one line of JSON (`FleetMachineCopied`) for each machine as soon as that one is done.
 */
async function POST_handler(request: Request): Promise<Response> {
  const refused = guardWrite(request);
  if (refused) return refused;
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Copying to several machines', async () => {
    const { machineIds, ...body } = await readFleetBody(request, '"machineIds", "items" and "withSecrets"');
    if (!Array.isArray(machineIds) || machineIds.length === 0) throw FleetError.of('INVALID_REQUEST', 'Name at least one machine by its id.');
    const ids = machineIds.map(checkMachineId);
    const { items, withSecrets, withMemories, replace } = validateCopyRequest(body);
    return createJsonEventStreamResponse<Partial<FleetMachineCopied>>(
      (tell) => copyToMachines(ids, { items, withSecrets, withMemories, replace }, tell),
      () => ({}),
    );
  });
}

export const POST = withWorkspaceRoute(POST_handler);
