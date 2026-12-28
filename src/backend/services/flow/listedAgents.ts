import { renameAgentInConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { StorageKey } from '@/shared/types/storage';
import { listCollectionItems } from '@/utils/storage/backend';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';

interface Listed {
  names: Map<string, string>;
  changed?: Map<string, string | undefined>;
  loading?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoListedAgents?: Map<string, Listed> };
const everyWorkspace = host.__flujoListedAgents ??= followAgents();

function followAgents(): Map<string, Listed> {
  const known = new Map<string, Listed>();
  onStoredChange(({ workspace, collection, id, value }) => {
    if (collection !== StorageKey.FLOWS || !id) return;
    runWithWorkspace(workspace, () => {
      const raw = (value as { name?: unknown } | undefined)?.name;
      const name = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
      const listedHere = known.get(getWorkspaceDataDir());
      if (listedHere) {
        listedHere.changed?.set(id, name);
        if (name) listedHere.names.set(id, name);
        else listedHere.names.delete(id);
      }
      if (name) renameAgentInConversationIndex(id, name);
    });
  });
  return known;
}

async function readAll(known: Listed): Promise<void> {
  known.changed = new Map();
  const flows = await listCollectionItems<{ id?: string; name?: string }>(StorageKey.FLOWS);
  const next = new Map<string, string>();
  for (const { id, name } of flows) {
    if (typeof id === 'string' && typeof name === 'string' && name.trim()) next.set(id, name.trim());
  }
  for (const [id, name] of known.changed) {
    if (name) next.set(id, name);
    else next.delete(id);
  }
  delete known.changed;
  known.names = next;
}

export async function openListedAgents(): Promise<void> {
  const key = getWorkspaceDataDir();
  let known = everyWorkspace.get(key);
  if (!known) everyWorkspace.set(key, known = { names: new Map() });
  await (known.loading ??= readAll(known).catch(error => {
    everyWorkspace.delete(key);
    throw error;
  }));
}

export const listedAgentName = (id: string): string | undefined =>
  everyWorkspace.get(getWorkspaceDataDir())?.names.get(id);

/** What a saved agent is called now. Undefined when there is none, or when the agents cannot be read just now. */
export async function nameOfAgent(id: string): Promise<string | undefined> {
  await openListedAgents().catch(() => undefined);
  return listedAgentName(id);
}
