import { v5 as uuidv5 } from 'uuid';
import type { Model } from '@/shared/types/model';
import { asFleetModel } from '@/shared/fleetModels';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import { StorageKey } from '@/shared/types/storage';
import { withModelApiNames } from '@/shared/types/model/apiName';
import { ANY_KEY, needsNoKey } from '@/shared/types/model/connection';
import { RefusedError } from '@/shared/refusal';
import { DamagedFileError, loadItem } from '@/utils/storage/backend';

/** Namespace of the ids given to models that were saved without one (#1350). */
const MISSING_MODEL_ID_NAMESPACE = '9dde3939-7b78-498c-a6d6-e0e91dc97fbc';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasId = (model: Record<string, unknown>): boolean =>
  typeof model.id === 'string' && model.id.trim() !== '';

/**
 * Gives every stored model without an id one, so it can be read, edited and
 * deleted again. The id comes from the record's place and content (never its
 * key), so every reader gets the same id until it is written back.
 */
export function withStoredModelIds(stored: Model[]): { models: Model[]; healed: number } {
  if (!Array.isArray(stored) || stored.every(model => !isRecord(model) || hasId(model))) {
    return { models: stored, healed: 0 };
  }
  const taken = new Set(stored.filter(model => isRecord(model) && hasId(model)).map(model => model.id));
  let healed = 0;
  const models = stored.map((model, index) => {
    if (!isRecord(model) || hasId(model)) return model;
    const { ApiKey: _key, ...described } = model;
    void _key;
    const seed = `${index}:${JSON.stringify(described)}`;
    let id = uuidv5(seed, MISSING_MODEL_ID_NAMESPACE);
    for (let attempt = 1; taken.has(id); attempt += 1) id = uuidv5(`${attempt}:${seed}`, MISSING_MODEL_ID_NAMESPACE);
    taken.add(id);
    healed += 1;
    return { ...model, id };
  });
  return { models, healed };
}

/**
 * Models "Use here" saved before #1954 become Fleet models, and every Fleet model points at the relay of its own
 * machine. Readers see the current shape at once; it is written back with the healed ids.
 */
export function withCurrentFleetModels(stored: Model[]): { models: Model[]; healed: number } {
  if (!Array.isArray(stored)) return { models: stored, healed: 0 };
  let healed = 0;
  const models = stored.map(model => {
    if (!isRecord(model)) return model;
    const current = asFleetModel(model);
    if (current !== model) healed += 1;
    return current;
  });
  return healed > 0 ? { models, healed } : { models: stored, healed: 0 };
}

/** Until 3.52.0 every AI of an Antigravity connection was saved as one that reads only text. */
export function withPicturesThroughAntigravity(stored: Model[]): { models: Model[]; healed: number } {
  let healed = 0;
  const models = stored.map(model => {
    if (!isRecord(model) || resolveModelAdapter(model.provider, model.adapter) !== 'antigravity-cli') return model;
    const inputs = antigravityInputs(model.name);
    if (model.visionInputCapability === inputs.visionInputCapability && model.inputModalities?.join() === inputs.inputModalities.join()) return model;
    healed += 1;
    return { ...model, ...inputs };
  });
  return healed > 0 ? { models, healed } : { models: stored, healed: 0 };
}

/**
 * An AI on the person's own computer or network that came without a key, for example from a backup or a package, is
 * asked with any key, as if it had been added on the page. For answering only: what is saved keeps its empty key, so a
 * real one can still be filled in.
 */
export function withKeysWhereNoneIsNeeded(stored: Model[]): Model[] {
  if (!Array.isArray(stored)) return stored;
  return stored.map(model => isRecord(model) && !model.ApiKey?.trim() && needsNoKey(model) ? { ...model, ApiKey: ANY_KEY } : model);
}

/** The saved AIs are there and could not be read just now. That says nothing about which there are. */
export class AisNotReadableError extends RefusedError {
  constructor(cause: unknown) {
    super('The saved AIs could not be read just now. None was deleted, and nothing was changed. Try again in a moment.', 503, 'ais-not-readable');
    this.cause = cause;
  }
}

/**
 * The stored models, each with an id and in its current shape. `healed` counts models not yet written back. Throws
 * `AisNotReadableError` when they cannot be read, so nobody takes them for deleted.
 */
export async function loadStoredModels(): Promise<{ models: Model[]; healed: number }> {
  const stored = await loadItem<Model[]>(StorageKey.MODELS, []).catch((error: unknown) => {
    throw error instanceof DamagedFileError ? error : new AisNotReadableError(error);
  });
  if (!Array.isArray(stored)) throw new Error('models.json holds no list of AIs.');
  const withIds = withStoredModelIds(stored);
  const current = withCurrentFleetModels(withIds.models);
  const seeing = withPicturesThroughAntigravity(current.models);
  return { models: withModelApiNames(seeing.models), healed: withIds.healed + current.healed + seeing.healed };
}
