// Who uses each app, for the page that lists them all.
import type { McpServerUse } from '@/shared/types/mcp/serverUsage';
import { byName, type WhereUsed, type WhereUsedRef } from '@/utils/shared/whereUsed';
import { findUsesOfApps } from './serverDeletion';

/** Whose names the one who asks may see. Of the others only the number is said. */
export interface MayName {
  personas: boolean;
  personaAutomations: boolean;
}

function refOf({ place }: McpServerUse, may: MayName): WhereUsedRef {
  const ref = (kind: WhereUsedRef['kind'], id: string, name = '', mayName = true): WhereUsedRef => (
    mayName ? { kind, id, name } : { kind, id: '', name: '' }
  );
  switch (place.kind) {
    case 'automation': return ref('automation', place.executionId, place.automationName, !place.personaControlled || may.personaAutomations);
    case 'persona-app': return ref('persona', place.personaId, place.personaName, may.personas);
    case 'flow': return place.personaId
      ? ref('persona', place.personaId, place.personaName, may.personas)
      : ref('flow', place.flowId, place.flowName);
  }
}

/** An agent that uses an app itself and in a flow of its own counts once. */
export async function readAppUsage(may: MayName): Promise<WhereUsed> {
  const uses = await findUsesOfApps();
  return Object.fromEntries([...uses].map(([serverName, places]) => {
    const refs = new Map(places.map((use) => [
      use.place.kind !== 'automation' && use.place.personaId ? `persona:${use.place.personaId}` : use.key,
      refOf(use, may),
    ]));
    return [serverName, [...refs.values()].sort(byName)];
  }));
}
