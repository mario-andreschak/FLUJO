import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { fleetAnswer, fleetRoute } from '@/backend/services/fleet/answers';
import { fleetDirectory } from '@/backend/services/fleet/offers';

export const runtime = 'nodejs';

/**
 * Every linked machine with its state and what it offers (`FleetDirectoryEntry[]`), for the `fleet_machines` tool
 * and the "use here" picker. Sleeping machines are listed without waking them. `?machine=<id>` asks only that one.
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  return fleetRoute('Listing the fleet', async () => fleetAnswer({ machines: await fleetDirectory(new URL(request.url).searchParams.get('machine')) }));
}

export const GET = withWorkspaceRoute(GET_handler);
