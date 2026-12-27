import { readTrashItems } from '@/backend/services/trash';
import type { Model } from '@/shared/types/model';
import { withModelApiNames } from '@/shared/types/model/apiName';
import { knownAddressOf } from '@/shared/types/model/connection';
import { sameKeyDestination } from '@/shared/types/model/keyDestination';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { withModelCatalogEdit, type DeletedModel } from './catalogAdmission';
import { loadStoredModels, withStoredModelIds } from './storedModels';

/**
 * A backup has no keys, so an AI known here keeps its own. One that uses another service by now stays as it is, and one
 * without address and key gets both back.
 */
function together(known: Model, archived: Model): Model {
  const here = known.baseUrl || known.ApiKey ? known : { ...known, baseUrl: archived.baseUrl };
  if (!sameKeyDestination(here, { ...archived, baseUrl: archived.baseUrl ?? here.baseUrl })) return known;
  const { ownerCredentialBinding: _binding, ...rest } = archived;
  void _binding;
  const { ApiKey, baseUrl, ownerCredentialBinding } = here;
  return { ...rest, ...(ApiKey ? { ApiKey } : {}), ...(baseUrl ? { baseUrl } : {}), ...(ownerCredentialBinding ? { ownerCredentialBinding } : {}) };
}

/** An AI nobody knows here any more. */
function anew(archived: Model): Model {
  const baseUrl = archived.baseUrl || knownAddressOf(archived);
  return { ...archived, ...(baseUrl ? { baseUrl } : {}) };
}

function withoutBackupNotes(model: Model): Model {
  const { keyWasSet: _keyWasSet, ...stored } = model as Model & { keyWasSet?: unknown };
  void _keyWasSet;
  return stored;
}

/** Puts AIs back as they were, those that are here in their place. */
export function putModels(models: readonly Model[]): Promise<void> {
  return withModelCatalogEdit(async () => {
    const back = new Map(models.map(model => [model.id, model]));
    const next = (await loadStoredModels()).models.map(model => {
      const before = back.get(model.id);
      back.delete(model.id);
      return before ?? model;
    });
    await saveItem(StorageKey.MODELS, withModelApiNames([...next, ...back.values()]));
  });
}

/** Puts the AIs of a backup together with those that are here. Added ones stay; missing ones come back to their place. */
export function restoreModels(backup: Model[]): Promise<void> {
  return withModelCatalogEdit(async () => {
    const archived = withStoredModelIds(backup).models.map(withoutBackupNotes);
    const next = [...(await loadStoredModels()).models];
    const deleted = new Map((await readTrashItems<DeletedModel>({ kind: 'model' })).map(({ payload: { model } }) => [model.id, model] as const).reverse());
    archived.forEach((model, index) => {
      const at = next.findIndex(({ id }) => id === model.id);
      const known = next[at] ?? deleted.get(model.id);
      const restored = { ...(known ? together(known, model) : anew(model)) };
      restored.ApiKey ??= '';
      const before = next.findIndex(({ id }) => id === archived[index - 1]?.id);
      next.splice(at < 0 ? before + 1 : at, at < 0 ? 0 : 1, restored);
    });
    await saveItem(StorageKey.MODELS, withModelApiNames(next));
  });
}
