import { unloadModel } from '@/backend/services/ollama';
import { getLoadedModel, normaliseOllamaRoot, setLoadedModel, withOllamaLock } from '@/backend/services/ollama/modelRegistry';
import type { Model } from '@/shared/types/model';
import { passedOnTo } from '@/shared/types/model/passedOn';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/handlers/oneOllamaModelAtATime');

interface Checks {
  beforeUnload?: () => Promise<void>;
  beforeNoting: () => Promise<void>;
}

/** Calls to the same Ollama wait for each other, and another model there is unloaded first, so that its memory is free (#242). One that Ollama passes on needs no memory there. */
export async function oneOllamaModelAtATime<T>(model: Model, call: () => Promise<T>, { beforeUnload, beforeNoting }: Checks): Promise<T> {
  if (model.provider !== 'ollama' || !model.baseUrl || passedOnTo(model)) return call();
  const root = normaliseOllamaRoot(model.baseUrl);
  return withOllamaLock(root, async () => {
    const loaded = getLoadedModel(root);
    if (loaded && loaded !== model.name) {
      await beforeUnload?.();
      log.info(`Unloading "${loaded}" on ${root} to free memory for "${model.name}"`);
      await unloadModel(root, loaded);
    }
    const result = await call();
    await beforeNoting();
    setLoadedModel(root, model.name);
    return result;
  });
}
