import { FLEET_REMOVE_KINDS, type FleetRemoveKind, type FleetRemoveRequest, type FleetRemoveResult } from '@/shared/types/fleet';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { idByName, KIND_WORDS, type Named } from './byName';
import { fleetJson } from './client';
import { deleteItem } from './deleteItem';
import { noteDescriptionChanged } from './describeFreshness';
import { FleetError, isFleetError } from './errors';
import { recordFleetEvent } from './events';
import { asWorkOf } from './fleetCaller';
import type { FleetPrincipal } from './internalAuth';
import { getLink } from './links';
import { REMOVE_PATH } from './routes';

/** Deleting an agent, an app or an AI model on a linked machine for `fleet_remove` (#1917). */

export function validateRemoveRequest(value: Record<string, unknown>): FleetRemoveRequest {
  const { kind, name } = value;
  if (!FLEET_REMOVE_KINDS.includes(kind as FleetRemoveKind) || typeof name !== 'string' || !name.trim()) {
    throw FleetError.of('INVALID_REQUEST', `Say what to delete: "kind" (${FLEET_REMOVE_KINDS.join(', ')}) and "name".`);
  }
  return { kind: kind as FleetRemoveKind, name };
}

/** How an older FLUJO answers a path it does not know: no scope covers it, or there is no such route. */
const UNKNOWN_THERE = /needs the "impersonate" scope|^404:/;

/** `POST /api/fleet/machines/[machineId]/remove`. */
export async function removeFromMachine(machineId: string, request: FleetRemoveRequest): Promise<FleetRemoveResult> {
  const link = await getLink(machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'This machine is not linked.', { action: 'Link it on the Fleet page first.' });
  const name = link.localName || link.card.name;
  if (!link.scopesHeld.includes('manage')) {
    throw FleetError.of('SCOPE_DENIED', `${name} does not allow this machine to delete things there.`, {
      action: `On ${name}, open Fleet and allow "manage" for this machine.`,
    });
  }
  const removed = await fleetJson<FleetRemoveResult>(machineId, REMOVE_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
  }).catch((error: unknown) => {
    const detail = isFleetError(error) ? error.problem.detail : undefined;
    if (!detail || !UNKNOWN_THERE.test(detail)) throw error;
    throw FleetError.of('VERSION_MISMATCH', `The FLUJO on ${name} is older than this one and cannot delete things for another machine.`, {
      detail, action: `Update FLUJO on ${name}, then try again.`,
    });
  });
  noteDescriptionChanged(machineId);
  recordFleetEvent({ kind: 'copy', toMachineId: machineId, text: `Deleted the ${KIND_WORDS[removed.kind]} "${removed.name}" on ${name}.` });
  return removed;
}

async function itemsOf(kind: FleetRemoveKind): Promise<Named[]> {
  switch (kind) {
    case 'model': return (await modelService.loadModels()).map(model => ({ id: model.id, names: [model.displayName, model.name] }));
    case 'flow': return (await flowService.loadFlows()).map(flow => ({ id: flow.id, names: [flow.name] }));
    case 'mcp-server': {
      const configs = await mcpService.loadServerConfigs();
      if (!Array.isArray(configs)) throw FleetError.of('INTERNAL', 'The apps could not be read right now.', { detail: configs.error, action: 'Try again in a moment.' });
      return configs.map(config => ({ id: config.name, names: [config.name] }));
    }
  }
}

/** `POST /api/fleet/remove`: a linked machine deletes something here. The person can take it back ("Changed by other machines"). */
export async function removeHere(principal: FleetPrincipal | null, request: FleetRemoveRequest): Promise<FleetRemoveResult> {
  if (!principal?.scopes.includes('manage')) {
    throw FleetError.of('SCOPE_DENIED', 'That machine may not delete things here.', { action: 'Allow "manage" for it on the Fleet page of this machine.' });
  }
  return runWithWorkspace(DEFAULT_WORKSPACE, () => asWorkOf(principal.peerId, async () => {
    const items = await itemsOf(request.kind);
    const id = idByName(request.kind, request.name, items);
    const name = items.find(item => item.id === id)!.names.find(Boolean) ?? id;
    const outcome = await deleteItem(request.kind, id);
    if (!outcome.deleted) throw FleetError.of('INVALID_REQUEST', `The ${KIND_WORDS[request.kind]} "${name}" could not be deleted.`, { detail: outcome.reason });
    noteDescriptionChanged();
    return { kind: request.kind, id, name, usedBy: outcome.usedBy };
  }));
}
