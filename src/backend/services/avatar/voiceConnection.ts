import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { AvatarVoiceChoice } from '@/shared/types/avatar';
import { modelService } from '@/backend/services/model';
import { resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { placeOfModel } from '@/backend/services/sharedValues/places';

/** Every model that shared the chosen key, so the choice outlives the deletion of one of them. */
interface VoicePreference { modelIds: string[] }

function administratorKey(): string {
  return process.env.FLUJO_AVATAR_OPENROUTER_KEY || process.env.OPENROUTER_API_KEY || '';
}

/** The voice speaks with OpenRouter itself, whatever address the AI has. */
const OPENROUTER = { provider: 'openrouter', adapter: 'openrouter-agent' } as const;

async function openRouterModels() {
  const found: Array<{ key: string; modelId: string; label: string }> = [];
  for (const model of await modelService.loadModels()) {
    if (model.provider !== 'openrouter' || !model.ApiKey) continue;
    const key = await resolveAndDecryptApiKey(model.ApiKey, placeOfModel({ ...OPENROUTER, name: model.displayName || model.name })).catch(() => null);
    if (key) found.push({ key, modelId: model.id, label: model.displayName || model.name });
  }
  return found;
}

/** One entry per OpenRouter key: voice needs the connection, not a certain model. */
async function current() {
  const models = await openRouterModels();
  const saved = models.filter((model, index) => models.findIndex(other => other.key === model.key) === index);
  const preference = await loadItem<VoicePreference | null>(StorageKey.AVATAR_VOICE, null);
  const chosenKey = models.find(model => preference?.modelIds.includes(model.modelId))?.key;
  return { saved, chosen: saved.find(entry => entry.key === chosenKey) ?? saved[0] };
}

export async function avatarVoiceKey(): Promise<string> {
  return administratorKey() || (await current()).chosen?.key || '';
}

export async function readAvatarVoiceChoice(): Promise<AvatarVoiceChoice> {
  if (administratorKey()) return { setByAdministrator: true, selected: null, options: [] };
  const { saved, chosen } = await current();
  return {
    setByAdministrator: false,
    selected: chosen?.modelId ?? null,
    options: saved.map(({ modelId, label }) => ({ modelId, label })),
  };
}

export async function chooseAvatarVoice(modelId: string): Promise<boolean> {
  const models = await openRouterModels();
  const key = models.find(model => model.modelId === modelId)?.key;
  if (!key) return false;
  const modelIds = models.filter(model => model.key === key).map(model => model.modelId);
  await saveItem<VoicePreference>(StorageKey.AVATAR_VOICE, { modelIds });
  return true;
}
