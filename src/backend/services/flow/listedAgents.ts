import { renameAgentInConversationIndex, renamePersonaInConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { StorageKey } from '@/shared/types/storage';
import { listCollectionItems } from '@/utils/storage/backend';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';

type Which = 'flows' | 'personas';

interface Listed {
  flows: Map<string, string>;
  personas: Map<string, string>;
  changedFlows?: Map<string, string | undefined>;
  changedPersonas?: Map<string, string | undefined>;
  loading?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoListedAgents?: Map<string, Listed> };
const everyWorkspace = host.__flujoListedAgents ??= followAgents();

function whichOf(collection: string): Which | undefined {
  if (collection === StorageKey.FLOWS) return 'flows';
  if (collection === ENDURING_AGENT_COLLECTIONS.personas) return 'personas';
  return undefined;
}

function followAgents(): Map<string, Listed> {
  const known = new Map<string, Listed>();
  onStoredChange(({ workspace, collection, id, value }) => {
    const which = whichOf(collection);
    if (!which || !id) return;
    runWithWorkspace(workspace, () => {
      const raw = (value as { name?: unknown } | undefined)?.name;
      const name = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
      const listedHere = known.get(getWorkspaceDataDir());
      let wasNamed: string | undefined;
      if (listedHere) {
        const changed = which === 'flows' ? listedHere.changedFlows : listedHere.changedPersonas;
        const names = listedHere[which];
        wasNamed = names.get(id);
        changed?.set(id, name);
        if (name) names.set(id, name);
        else names.delete(id);
        if (!changed && wasNamed === name) return;
      }
      if (name) {
        if (which === 'flows') renameAgentInConversationIndex(id, name, wasNamed !== undefined);
        else renamePersonaInConversationIndex(id, name, wasNamed !== undefined);
      }
    });
  });
  return known;
}

async function readAll(known: Listed): Promise<void> {
  known.changedFlows = new Map();
  known.changedPersonas = new Map();
  const [flows, personas] = await Promise.all([
    listCollectionItems<{ id?: string; name?: string }>(StorageKey.FLOWS),
    listCollectionItems<{ id?: string; name?: string }>(ENDURING_AGENT_COLLECTIONS.personas),
  ]);
  const fill = (items: Array<{ id?: string; name?: string }>, changed: Map<string, string | undefined>) => {
    const next = new Map<string, string>();
    for (const { id, name } of items) {
      if (typeof id === 'string' && typeof name === 'string' && name.trim()) next.set(id, name.trim());
    }
    for (const [id, name] of changed) {
      if (name) next.set(id, name);
      else next.delete(id);
    }
    return next;
  };
  known.flows = fill(flows, known.changedFlows);
  known.personas = fill(personas, known.changedPersonas);
  delete known.changedFlows;
  delete known.changedPersonas;
}

export async function openListedAgents(): Promise<void> {
  const key = getWorkspaceDataDir();
  let known = everyWorkspace.get(key);
  if (!known) everyWorkspace.set(key, known = { flows: new Map(), personas: new Map() });
  await (known.loading ??= readAll(known).catch(error => {
    everyWorkspace.delete(key);
    throw error;
  }));
}

export const listedAgentName = (id: string): string | undefined =>
  everyWorkspace.get(getWorkspaceDataDir())?.flows.get(id);

export const listedPersonaName = (id: string): string | undefined =>
  everyWorkspace.get(getWorkspaceDataDir())?.personas.get(id);

export function currentAgentNameOf(
  { flowId, personaId, personaArchived, agentName }: Pick<ConversationSummary, 'flowId' | 'personaId' | 'personaArchived' | 'agentName'>,
): string | undefined {
  if (personaArchived) return undefined;
  return (personaId && listedPersonaName(personaId)) ?? (flowId && listedAgentName(flowId)) ?? agentName;
}

/** What a saved agent is called now. Undefined when there is none, or when the agents cannot be read just now. */
export async function nameOfAgent(id: string): Promise<string | undefined> {
  await openListedAgents().catch(() => undefined);
  return listedAgentName(id);
}
