import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetsConfigured, resolveFleetsConfig } from '@/backend/services/factory/fleetsConfig';
import { readFactoryFleets } from '@/backend/services/factory/fleetsSnapshot';
import { loadStoredModels } from '@/backend/services/model/storedModels';
import type { FactoryFleetLinks, FactoryFleets } from '@/shared/types/factoryFleets';
import { factoryObservatoryConfigured, readFactoryObservatorySnapshot } from '@/backend/services/factory/observatorySnapshot';
import { ultrateamIndex } from '@/backend/services/ultrateam/teamStore';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

const NO_STORE = { 'Cache-Control': 'no-store' };

function unavailable(error: unknown): Response {
  const code = error instanceof Error && error.message === 'FACTORY_NOT_CONFIGURED' ? 'FACTORY_NOT_CONFIGURED' : 'FACTORY_UNAVAILABLE';
  return Response.json({ error: code }, { status: 503, headers: NO_STORE });
}

/**
 * Local operator view; the FACTORY bearers never reach browser code. Read only. Besides a loopback request it also
 * answers one that came through the owner's sign-in proxy (`ownerGate`, see hasOwnerGateProof), so a FLUJO kept in
 * localhost mode on a server can show its swarm to its signed-in owner.
 *   ?status  whether there is anything to show (settings, chat teams, fleets)
 *   ?fleets  the cloud-lite fleets (the fleet setting, else FACTORY_FLEETS_URL / FACTORY_FLEETS_TOKEN; see fleetsConfig.ts),
 *            each with the FLUJO fallback policy its models come from. Changes go through ./fleets.
 *   (none)   the one configured FACTORY (FACTORY_OBSERVATORY_URL / _ID / _TOKEN)
 */
/** Per fleet, from the fleet setting: its GitHub repository, and the FLUJO fallback policy its models come from, with its models. */
async function withLinks(fleets: FactoryFleets, links: Record<string, FactoryFleetLinks>): Promise<FactoryFleets> {
  if (!Object.keys(links).length) return fleets;
  const models = (await loadStoredModels().catch(() => ({ models: [] }))).models;
  return { ...fleets, fleets: fleets.fleets.map((plain) => {
    const fleet = links[plain.fleetId]?.repo ? { ...plain, repo: links[plain.fleetId].repo } : plain;
    const name = links[fleet.fleetId]?.policy;
    if (!name) return fleet;
    const policy = models.find((model) => model.name === name && model.fallbackPolicy);
    const members = (policy?.fallbackPolicy?.modelIds ?? []).map((id) => models.find((model) => model.id === id))
      .filter((model): model is NonNullable<typeof model> => Boolean(model)).map((model) => model.displayName || model.name);
    return { ...fleet, modelPolicy: { name, modelId: policy?.id ?? null, members } };
  }) };
}

async function GET_handler(request: Request): Promise<Response> {
  const notLocal = assertLocalRequest(request, { strictLoopback: true, ownerGate: true });
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const query = new URL(request.url).searchParams;
  if (query.has('status')) {
    // Chat teams (#1706) run on FACTORY boards inside the workspace, so the view also shows without the settings.
    const chatTeams = await ultrateamIndex().then((teams) => teams.size, () => 0);
    return Response.json({ configured: factoryObservatoryConfigured(), chatTeams, fleets: await fleetsConfigured() }, { headers: NO_STORE });
  }
  if (query.has('fleets')) {
    try {
      const config = await resolveFleetsConfig();
      return Response.json(await withLinks(await readFactoryFleets(config), config?.fleets ?? {}), { headers: NO_STORE });
    } catch (error) { return unavailable(error); }
  }
  try {
    const snapshot = await readFactoryObservatorySnapshot();
    return Response.json(snapshot, { headers: NO_STORE });
  } catch (error) {
    return unavailable(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
