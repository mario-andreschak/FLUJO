import type { FleetCopyItemKind } from '@/shared/types/fleet';
import { listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { FleetError } from './errors';
import { shownServerNames } from './fleetServerNames';
import { listLinks } from './links';

/** What each kind of item an agent may name is called for people. */
export const KIND_WORDS = { model: 'AI model', 'mcp-server': 'app', flow: 'agent', persona: 'agent with memory' } as const;
type NamedKind = keyof typeof KIND_WORDS;

interface NamedItem {
  id: string;
  name: string;
  names: ReadonlyArray<string | undefined>;
}

const named = (id: string, ...names: Array<string | undefined>): NamedItem => ({ id, name: names.find(Boolean) ?? id, names });

/** What an agent can name here. The agents that belong to an agent with memory are parts of it, so they are not listed. */
async function itemsOf(kind: NamedKind): Promise<NamedItem[]> {
  switch (kind) {
    case 'model': return (await modelService.loadModels()).map(model => named(model.id, model.displayName, model.name));
    case 'flow': return agentsToChoose(await flowService.loadFlows()).map(flow => named(flow.id, flow.name));
    case 'persona': return (await listPersonas()).map(persona => named(persona.id, persona.name));
    case 'mcp-server': {
      const [configs, links] = await Promise.all([mcpService.loadServerConfigs(), listLinks()]);
      if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The apps could not be read right now.', { detail: configs.error, action: 'Try again in a moment.' });
      const shown = shownServerNames(configs, links);
      return configs.map(config => named(config.name, shown.get(config.name), config.name));
    }
  }
}

/** The item called `wanted` (its id, or a name in any case). Says what there is when nothing or too much fits. */
export async function itemByName(kind: FleetCopyItemKind, wanted: string): Promise<NamedItem> {
  if (!Object.hasOwn(KIND_WORDS, kind)) {
    throw FleetError.of('INVALID_REQUEST', `An agent cannot copy a ${kind} on its own.`, { action: 'Ask the person to copy it on the page Machines.' });
  }
  const word = KIND_WORDS[kind as NamedKind];
  const items = await itemsOf(kind as NamedKind);
  const exact = items.find(item => item.id === wanted.trim());
  if (exact) return exact;
  const key = wanted.trim().toLowerCase();
  const found = items.filter(item => item.names.some(name => name?.trim().toLowerCase() === key));
  if (found.length === 1) return found[0];
  const list = (of: readonly NamedItem[]) => of.map(item => `"${item.name}" (${item.id})`).join(', ') || 'none';
  if (found.length > 1) {
    throw FleetError.of('INVALID_REQUEST', `Several items of the kind "${word}" are called "${wanted}".`, { action: `Use the id: ${list(found)}.` });
  }
  throw FleetError.of('INVALID_REQUEST', `There is no ${word} called "${wanted}".`, { action: `Pick one of these: ${list(items)}.` });
}
