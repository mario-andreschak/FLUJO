import { renameAgentInConversationIndex, renamePersonasInConversationIndex } from '@/backend/execution/flow/conversationIndex';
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
  loadingPersonas?: Promise<void>;
}

type Named = { id?: string; name?: string };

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
      if (listedHere) {
        const changed = which === 'flows' ? listedHere.changedFlows : listedHere.changedPersonas;
        const names = listedHere[which];
        changed?.set(id, name);
        if (which === 'personas' && names.get(id) === name) return;
        if (name) names.set(id, name);
        else names.delete(id);
      }
      if (name) {
        if (which === 'flows') renameAgentInConversationIndex(id, name);
        else renamePersonasInConversationIndex(new Map([[id, name]]));
      }
    });
  });
  return known;
}

function namesIn(items: readonly Named[], changed: ReadonlyMap<string, string | undefined>): Map<string, string> {
  const names = new Map<string, string>();
  for (const { id, name } of items) {
    if (typeof id === 'string' && typeof name === 'string' && name.trim()) names.set(id, name.trim());
  }
  for (const [id, name] of changed) {
    if (name) names.set(id, name);
    else names.delete(id);
  }
  return names;
}

async function readFlows(known: Listed): Promise<void> {
  known.changedFlows = new Map();
  known.flows = namesIn(await listCollectionItems<Named>(StorageKey.FLOWS), known.changedFlows);
  delete known.changedFlows;
}

/** Nobody waits for this: until it is done, a chat shows the name its agent had when it last answered there. */
async function readPersonas(known: Listed): Promise<void> {
  known.changedPersonas = new Map();
  known.personas = namesIn(await listCollectionItems<Named>(ENDURING_AGENT_COLLECTIONS.personas), known.changedPersonas);
  delete known.changedPersonas;
  renamePersonasInConversationIndex(known.personas);
}

export async function openListedAgents(): Promise<void> {
  const key = getWorkspaceDataDir();
  const known: Listed = everyWorkspace.get(key) ?? { flows: new Map(), personas: new Map() };
  everyWorkspace.set(key, known);
  known.loadingPersonas ??= readPersonas(known).catch(() => { delete known.loadingPersonas; });
  await (known.loading ??= readFlows(known).catch(error => {
    everyWorkspace.delete(key);
    throw error;
  }));
}

/** Also waits until it is known what the agents with memory are called. */
export async function openListedPersonas(): Promise<void> {
  await openListedAgents();
  await everyWorkspace.get(getWorkspaceDataDir())?.loadingPersonas;
}

export const listedAgentName = (id: string): string | undefined =>
  everyWorkspace.get(getWorkspaceDataDir())?.flows.get(id);

export const listedPersonaName = (id: string): string | undefined =>
  everyWorkspace.get(getWorkspaceDataDir())?.personas.get(id);

export function currentAgentNameOf(
  { flowId, personaId, personaArchived, agentName }: Pick<ConversationSummary, 'flowId' | 'personaId' | 'personaArchived' | 'agentName'>,
): string | undefined {
  if (personaArchived) return undefined;
  if (personaId) return listedPersonaName(personaId) ?? agentName;
  return (flowId && listedAgentName(flowId)) ?? agentName;
}

/** What a saved agent is called now. Undefined when there is none, or when the agents cannot be read just now. */
export async function nameOfAgent(id: string): Promise<string | undefined> {
  await openListedAgents().catch(() => undefined);
  return listedAgentName(id);
}

export async function nameOfPersona(id: string): Promise<string | undefined> {
  await openListedPersonas().catch(() => undefined);
  return listedPersonaName(id);
}

export async function personaNameOfState(state: {
  personaAttribution?: { personaId?: string };
  personaTargetId?: string;
  personaInstructionContext?: { personaName?: string };
} | null | undefined): Promise<string | undefined> {
  const personaId = state?.personaAttribution?.personaId ?? state?.personaTargetId;
  if (!personaId) return undefined;
  return (await nameOfPersona(personaId)) ?? state?.personaInstructionContext?.personaName;
}
