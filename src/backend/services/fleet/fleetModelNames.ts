import type { Model } from '@/shared/types/model';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { followedFleetModelName, isFleetModel } from '@/shared/fleetModels';
import { modelService } from '@/backend/services/model';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import { linkName } from './links';
import { readAllLinks } from './linkStore';

/**
 * Fleet models (#1954) are named "<model> · <machine>" with the name this FLUJO gives the machine, so renaming the
 * machine on the Fleet page renames its models. A name the person gave a model stays. The model list shows the new
 * names at once; saving them waits, like any model edit, until no chat is using the model.
 */

const log = createLogger('backend/services/fleet/fleetModelNames');

interface MachineNames { name: string; card: string }

async function machineNames(): Promise<Map<string, MachineNames>> {
  const links = (await readAllLinks()).filter(link => !link.revokedAt);
  return new Map(links.map(link => [link.machineId, { name: linkName(link), card: link.card.name }]));
}

function renamed(models: readonly Model[], names: Map<string, MachineNames>): Map<string, string> {
  const result = new Map<string, string>();
  for (const model of models) {
    if (!isFleetModel(model) || !model.fleet) continue;
    const machine = names.get(model.fleet.machineId);
    const wanted = machine && followedFleetModelName(model, machine.name, machine.card);
    const taken = wanted && models.some(other => other.id !== model.id
      && (result.get(other.id) ?? other.displayName)?.trim().toLowerCase() === wanted.toLowerCase());
    if (wanted && !taken) result.set(model.id, wanted);
  }
  return result;
}

const saving = new Map<string, Promise<void>>();

/** Saves the names Fleet models should have now. Never throws; one run per workspace at a time. */
export function saveFollowedFleetModelNames(): Promise<void> {
  const workspace = getCurrentWorkspace();
  const running = saving.get(workspace);
  if (running) return running;
  const run = (async () => {
    try {
      const models = await modelService.loadModels({ withoutFollowedNames: true });
      for (const [id, displayName] of renamed(models, await machineNames())) {
        const model = models.find(item => item.id === id);
        if (!model?.fleet) continue;
        const saved = await modelService.updateModel({ ...model, displayName, fleet: { ...model.fleet, shownAs: displayName }, ApiKey: MASKED_API_KEY });
        if (!saved.success) log.warn('A Fleet model keeps its old name for now', { error: saved.error });
      }
    } catch (error) {
      log.warn('Could not rename Fleet models after their machine was renamed', { error });
    } finally {
      saving.delete(workspace);
    }
  })();
  saving.set(workspace, run);
  return run;
}

/** The models with the names their machines give them now; saving the names starts in the background. */
export async function withFollowedFleetModelNames<T extends Model>(models: T[]): Promise<T[]> {
  if (!models.some(model => isFleetModel(model))) return models;
  const names = renamed(models, await machineNames().catch(() => new Map<string, MachineNames>()));
  if (names.size === 0) return models;
  void saveFollowedFleetModelNames();
  return models.map(model => {
    const displayName = names.get(model.id);
    return displayName && model.fleet ? { ...model, displayName, fleet: { ...model.fleet, shownAs: displayName } } : model;
  });
}
