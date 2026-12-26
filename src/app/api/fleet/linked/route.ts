import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetAnswer, fleetRoute } from '@/backend/services/fleet/answers';
import { linkedMachines } from '@/backend/services/fleet/linkedMachines';
import { assertUnlocked } from '@/utils/encryption/lockGate';

export const runtime = 'nodejs';

/** The names of the linked machines and since when one is away, for the lists its AIs, agents and apps stand in. Asks no machine. */
async function GET_handler(_request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Listing the linked machines', async () => fleetAnswer({ machines: await linkedMachines() }));
}

export const GET = withWorkspaceRoute(GET_handler);
