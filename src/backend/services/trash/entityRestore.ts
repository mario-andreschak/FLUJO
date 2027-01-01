import { restoreA2APeer, type StoredA2APeerRecord } from '@/backend/services/a2a/peers';
import { flowService } from '@/backend/services/flow';
import { restoreHarnessRun } from '@/backend/services/harness/service';
import { mcpService } from '@/backend/services/mcp';
import { agentAsNow, currentAppNames } from '@/backend/services/mcp/appNames';
import { modelService } from '@/backend/services/model';
import type { DeletedModel } from '@/backend/services/model/catalogAdmission';
import { restoreInstalledPackage, type DeletedPackage } from '@/backend/services/packages/installPackage';
import { withPackageOperation } from '@/backend/services/packages/packageOperations';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { ClearedStarts } from '@/backend/services/scheduler/startLine';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import type { SharedItemKind } from '@/backend/services/sharedItems/kinds';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { ticketService } from '@/backend/services/ticket';
import {
  restorePersonaCreationDraft,
  restorePersonaFromTrash,
  restorePersonaWorkItems,
  restoreRoleFromTrash,
  type DeletedPersonaTasks,
} from '@/backend/services/enduringAgents';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import { pumpPersonaFlowDispatches } from '@/backend/services/enduringAgents/personaDispatcher';
import { listPersonaAppGrants } from '@/backend/services/enduringAgents/store';
import type { Persona, PersonaCreationDraft, RoleDefinition } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { HarnessRun } from '@/shared/types/harness';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { Ticket } from '@/shared/types/ticket';
import { createLogger } from '@/utils/logger';
import { loadTrashItem, restoreTrashItem, type InUse, type TrashEntry } from './index';

const log = createLogger('backend/services/trash/entityRestore');

/** Runs after the thing is back, so nothing here may fail the restore. */
async function noteRestored(kind: SharedItemKind, itemId: string): Promise<void> {
  const editor = await currentSharedEditor();
  if (!editor) return;
  const after = await loadSharedItem(kind, itemId);
  await recordChange(editor, { kind, itemId, action: 'restored', before: null, after });
}

/** An agent with memory knows its apps by the names they had when it was deleted. */
async function restorePersona(persona: Persona, deletedAt: number): Promise<void> {
  await restorePersonaFromTrash(persona);
  const apps = appsOfPersona(persona, await listPersonaAppGrants(persona.id));
  for (const [before, now] of await currentAppNames(apps, deletedAt)) await releasePersonaApp(persona.id, before, { replaceWith: now });
  void pumpPersonaFlowDispatches(persona.id)
    .catch(error => log.warn(`What waited for the agent ${persona.id} could not go on when it came back`, error));
}

/** Brings a deleted thing back through the service that owns it. All of a package comes back in one turn. */
export async function restoreDeletedEntity(id: string): Promise<TrashEntry | null> {
  const item = await loadTrashItem<DeletedPackage>(id);
  return item?.kind === 'package' ? withPackageOperation(item.payload.packageName, () => bringBack(id)) : bringBack(id);
}

const IN_USE: InUse = {
  flow: async id => Boolean(await flowService.getFlow(id)),
  model: async id => Boolean(await modelService.getModel(id)),
  automation: async id => Boolean(await getSchedulerService().get(id)),
};

function bringBack(id: string): Promise<TrashEntry | null> {
  const shared = async (kind: SharedItemKind, restored: Promise<string>) => {
    const itemId = await restored;
    await noteRestored(kind, itemId).catch(error => log.warn(`Could not note that ${kind} ${itemId} was restored`, error));
  };
  return restoreTrashItem<unknown>(id, async (payload, entry, placeFor) => {
    const { kind, deletedAt } = entry;
    if (kind === 'automation') return getSchedulerService().restore(payload as PlannedExecution, deletedAt, placeFor);
    if (kind === 'automation-starts') return getSchedulerService().restoreStarts(payload as ClearedStarts);
    if (kind === 'ticket') return ticketService.restoreTickets(payload as Ticket[]);
    if (kind === 'persona') return restorePersona(payload as Persona, deletedAt);
    if (kind === 'persona-draft') return restorePersonaCreationDraft(payload as PersonaCreationDraft);
    if (kind === 'persona-role') return restoreRoleFromTrash(payload as RoleDefinition);
    if (kind === 'persona-task') return restorePersonaWorkItems(payload as DeletedPersonaTasks);
    if (kind === 'flow') return shared(kind, agentAsNow(payload as Flow, deletedAt).then(agent => flowService.restoreFlow(agent, entry, placeFor)));
    if (kind === 'mcp-server') return shared(kind, mcpService.restoreServerConfig(payload as MCPServerConfig, placeFor));
    if (kind === 'model') return shared(kind, modelService.restoreModel(payload as DeletedModel, placeFor));
    if (kind === 'harness-run') return restoreHarnessRun(payload as HarnessRun);
    if (kind === 'outside-agent') return restoreA2APeer(payload as StoredA2APeerRecord);
    if (kind === 'package') return restoreInstalledPackage(payload as DeletedPackage, deletedAt);
    throw new Error(`FLUJO cannot restore "${kind}"`);
  }, IN_USE);
}
