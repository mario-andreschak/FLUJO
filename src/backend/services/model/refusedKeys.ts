import { credentialFingerprint } from '@/backend/services/statistics';
import type { Model } from '@/shared/types/model';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import { resolveAndDecryptApiKey } from './encryption';

const log = createLogger('backend/services/model/refusedKeys');

/** The id of an AI and the fingerprint of the key its service refused. Another key is another fingerprint. */
type RefusedKeys = Record<string, string>;

const line = new Map<string, Promise<unknown>>();
const readRefused = () => loadItem<RefusedKeys>(StorageKey.REFUSED_KEYS, {});

/** Remembers a refusal until this AI answers with its key or gets another one. */
export function noteKeyAnswer(modelId: string, fingerprint: string, answer: KeyAnswer): Promise<void> {
  if (answer === 'unknown') return Promise.resolve();
  return oneAfterTheOther(line, getCurrentWorkspace(), async () => {
    try {
      const { [modelId]: known, ...others } = await readRefused();
      if (answer === 'refused' && known !== fingerprint) await saveItem(StorageKey.REFUSED_KEYS, { ...others, [modelId]: fingerprint });
      if (answer === 'works' && known !== undefined) await saveItem(StorageKey.REFUSED_KEYS, others);
    } catch (error) {
      log.warn('Could not remember what a service said about a key.', { modelId, error });
    }
  });
}

async function isRefusedNow({ ApiKey }: Model, refused: string): Promise<boolean> {
  const key = ApiKey ? await resolveAndDecryptApiKey(ApiKey, 'compared-here') : null;
  return await credentialFingerprint(key) === refused;
}

/** Says for each AI whether its service refused the key it has now. */
export async function withRefusedKeys(models: readonly Model[]): Promise<Model[]> {
  const refused = await readRefused().catch((): RefusedKeys => ({}));
  return Promise.all(models.map(async model => (
    refused[model.id] !== undefined && await isRefusedNow(model, refused[model.id]).catch(() => false)
      ? { ...model, keyRefused: true } : model)));
}
