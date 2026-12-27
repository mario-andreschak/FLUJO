// Whether something that is named somewhere is still here, how it was called last, and what brings it back.
import { getPersona } from '@/backend/services/enduringAgents/store';
import { deletedMachines, linkName, readActiveLink, readAllLinks } from '@/backend/services/fleet/linkStore';
import { withoutUnreadable } from '@/backend/services/flow/agentNotReadable';
import { flowService } from '@/backend/services/flow/index';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { modelService } from '@/backend/services/model';
import { readTrashItems, type TrashEntry } from '@/backend/services/trash';
import type { GoneKind, GoneThing } from '@/shared/types/gone';

const TRASH_KIND = {
  ai: 'model', agent: 'flow', memory: 'persona', app: 'mcp-server', automation: 'automation', machine: 'machine',
} satisfies Record<GoneKind, string>;

const isHere: Record<GoneKind, (id: string) => Promise<boolean>> = {
  ai: async id => (await modelService.loadModels()).some(model => model.id === id),
  agent: async id => Boolean(await flowService.getFlow(id).catch(error => withoutUnreadable(error) ?? 'unreadable')),
  memory: async id => Boolean(await getPersona(id)),
  async app(id) {
    const configs = await loadServerConfigs();
    return !Array.isArray(configs) || configs.some(({ name }) => name === id);
  },
  automation: async id => (await (await import('@/backend/services/scheduler')).getSchedulerService().listConfigs()).some(execution => execution.id === id),
  machine: async id => Boolean(await readActiveLink(id)),
};

async function newestDeleted(kind: GoneKind, id: string, trash?: readonly TrashEntry[]): Promise<TrashEntry | undefined> {
  const items = kind === 'machine' ? await deletedMachines() : trash ?? await readTrashItems({ kind: TRASH_KIND[kind], itemId: id });
  return items.find((item) => item.itemId === id && item.kind === TRASH_KIND[kind]);
}

async function lastNameOfMachine(id: string): Promise<string> {
  const link = (await readAllLinks()).find(({ machineId }) => machineId === id);
  return link ? linkName(link) : '';
}

/** What is known of something that is not here. Who asks about many reads the trash once and gives it. */
export async function goneThing(kind: GoneKind, id: string, trash?: readonly TrashEntry[]): Promise<GoneThing> {
  const deleted = await newestDeleted(kind, id, trash);
  const name = deleted?.label ?? (kind === 'machine' ? await lastNameOfMachine(id) : '');
  if (!deleted) return { kind, id, name };
  const { id: trashId, deletedAt, expiresAt: keptUntil, counts } = deleted;
  return { kind, id, name, trashId, deletedAt, keptUntil, ...(counts?.automations ? { restingAutomations: counts.automations } : {}) };
}

/** The same, or `undefined` for something that is here. */
export async function goneIfNotHere(kind: GoneKind, id: string): Promise<GoneThing | undefined> {
  return await isHere[kind](id) ? undefined : goneThing(kind, id);
}
