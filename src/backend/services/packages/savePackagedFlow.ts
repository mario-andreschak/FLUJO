import { setTimeout as pause } from 'node:timers/promises';
import partition from 'lodash/partition';
import { flowService } from '@/backend/services/flow';
import type { Flow } from '@/shared/types/flow';
import type { KeptAgent } from '@/shared/types/package/install';
import { isWritten } from '@/shared/utils/flowPlaces';
import { isSame, mergeFlows } from '@/shared/utils/mergeFlows';

type Met = Omit<KeptAgent, 'id' | 'name'>;

/** What the person arranges around an agent, and what FLUJO notes itself. A package has no say in it. */
const arranged = ({ apiName, favorite, folder, createdAt, updatedAt }: Flow) => ({ apiName, favorite, folder, createdAt, updatedAt });

const linesOf = ({ edges }: Flow): string[] => edges
  .map(({ source, sourceHandle, target, targetHandle, data }) => JSON.stringify([source, sourceHandle ?? null, target, targetHandle ?? null, data ?? null]))
  .sort();

/** The connections of whoever changed them, or undefined when both did, each in another way. */
function connections(before: Flow, mine: Flow, packaged: Flow): Flow['edges'] | undefined {
  const [was, here, now] = [before, mine, packaged].map(linesOf);
  if (isSame(was, here) || isSame(here, now)) return packaged.edges;
  return isSame(was, now) ? mine.edges : undefined;
}

/** The agent of the new version with what the person changed in the one before. Undefined when no way through its steps would be what one of them meant. */
function withOwnChanges(before: Flow, mine: Flow, packaged: Flow): { flow: Flow; met: Met } | undefined {
  const edges = connections(before, mine, packaged);
  if (!edges) return undefined;
  const alone = (flow: Flow): Flow => ({ ...flow, ...arranged(mine), edges: [] });
  const { flow, replaced } = mergeFlows(alone(before), alone(mine), alone(packaged));
  const [had, has] = [before, packaged].map(({ nodes }) => new Set(nodes.map(({ id }) => id)));
  const connected = new Set(edges.flatMap(({ source, target }) => [source, target]));
  const [nodes, gone] = partition(flow.nodes, ({ id }) => has.has(id) || !had.has(id) || connected.has(id));
  const isBoth = replaced.some(place => isWritten(place) && !(place[0] === 'nodes' && gone.some(({ id }) => id === place[1])));
  return {
    flow: { ...flow, nodes, edges },
    met: { ...(isBoth ? { isBoth } : {}), ...(gone.length > 0 ? { goneSteps: gone.map(({ id, data }) => data.label || id) } : {}) },
  };
}

export interface SavedPackagedFlow {
  result: Awaited<ReturnType<typeof flowService.saveFlow>>;
  name: string;
  /** When the agent was saved as the package has it. */
  savedAt?: number;
  /** What a person should know, because they and the package changed the same. */
  met?: Met;
}

/**
 * Saves an agent as this version of its package has it, and then with what the person changed since the package last
 * saved it. The first state stays as a version: the next update tells by it who changed what.
 */
export async function savePackagedFlow(
  packaged: Flow,
  { isHere, lastSavedAt, newName, packagedName }: { isHere: boolean; lastSavedAt?: number; newName?: string; packagedName?: string },
): Promise<SavedPackagedFlow> {
  const here = isHere ? await flowService.getFlow(packaged.id) : null;
  const loaded = here && lastSavedAt ? await flowService.getFlowAsOf(packaged.id, lastSavedAt) : null;
  const before = loaded && (packagedName !== undefined && loaded.name !== packagedName ? { ...loaded, name: packagedName } : loaded);
  const now: Flow = { ...packaged, ...(here ? arranged(here) : {}) };
  const result = await flowService.saveFlow(now);
  const { name, updatedAt: savedAt = Date.now() } = now;
  if (!result.success) return { result, name };
  const mine = here && { ...here, ...(newName ? { name: newName } : {}) };
  if (!mine || !before || isSame({ ...before, ...arranged(mine) }, mine)) return { result, name, savedAt };

  const own = withOwnChanges(before, mine, now);
  if (!own) return { result, name, savedAt, met: { isRebuilt: true } };
  const { flow, met } = own;
  if (isSame({ ...flow, ...arranged(now) }, now)) return { result, name, savedAt, met };
  while (Date.now() <= savedAt) await pause(1);
  const kept = await flowService.saveFlow(flow);
  return kept.success ? { result, name: flow.name, savedAt, met } : { result, name, savedAt, met: { isRebuilt: true } };
}
