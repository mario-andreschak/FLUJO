import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { AvatarVoiceChoice } from '@/shared/types/avatar';
import { modelService } from '@/backend/services/model';
import { resolveAndDecryptApiKey } from '@/backend/services/model/encryption';

interface VoicePreference { modelId: string }

function administratorKey(): string {
  return process.env.FLUJO_AVATAR_OPENROUTER_KEY || process.env.OPENROUTER_API_KEY || '';
}

/** One entry per OpenRouter key: voice needs the connection, not a certain model. */
async function connections() {
  const byKey = new Map<string, { modelId: string; label: string }>();
  for (const model of await modelService.loadModels()) {
    if (model.provider !== 'openrouter' || !model.ApiKey) continue;
    const key = await resolveAndDecryptApiKey(model.ApiKey);
    if (key && !byKey.has(key)) byKey.set(key, { modelId: model.id, label: model.displayName || model.name });
  }
  return [...byKey].map(([key, connection]) => ({ key, ...connection }));
}

async function current() {
  const saved = await connections();
  const preference = await loadItem<VoicePreference | null>(StorageKey.AVATAR_VOICE, null);
  return { saved, chosen: saved.find(entry => entry.modelId === preference?.modelId) ?? saved[0] };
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
  if (!(await connections()).some(entry => entry.modelId === modelId)) return false;
  await saveItem<VoicePreference>(StorageKey.AVATAR_VOICE, { modelId });
  return true;
}
