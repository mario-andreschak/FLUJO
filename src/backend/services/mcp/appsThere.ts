// Apps of other computers (docs/features/fleet.md, "Use here"). Their calls go through the relay of this FLUJO, whose
// answer says in `problem` why the other computer cannot be called.
import { FleetError, lockedThere } from '@/backend/services/fleet/errors';
import { problemInBody } from '@/backend/services/fleet/wire';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import type { AppAway } from '@/shared/types/mcp/missingApp';

/** The call fails with the reason why the other computer cannot be called, not with a number that could mean anything. */
export const fetchFromThere: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (response.ok) return response;
  if (response.status === 423) throw lockedThere();
  const problem = problemInBody(await response.clone().json().catch(() => null));
  if (problem) throw new FleetError(problem);
  return response;
};

function reasonBehind(error: unknown): FleetError | undefined {
  if (error instanceof FleetError) return error;
  return error instanceof Error && error.cause ? reasonBehind(error.cause) : undefined;
}

/** What is known when an app of another computer did not start because of that computer. */
export async function awayFailure(config: MCPServerConfig, error: unknown): Promise<MCPServiceResponse | undefined> {
  const machineId = 'serverUrl' in config ? machineOfAppRelayUrl(config.serverUrl) : null;
  const reason = reasonBehind(error);
  if (!machineId || !reason) return undefined;
  const { getLink, linkName } = await import('@/backend/services/fleet/links');
  const link = await getLink(machineId);
  const { code, message: said, clockAheadMs, at } = reason.problem;
  const away: AppAway = {
    machineId, code, said, since: link?.unreachableSince ?? at,
    ...(link ? { machine: linkName(link) } : {}),
    ...(clockAheadMs ? { clockAheadMs } : {}),
  };
  return { success: false, error: reason.message, errorCode: code, away };
}
