import { flowService } from '@/backend/services/flow';
import type { Model } from '@/shared/types/model';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import type { AvatarWorldSnapshot } from '@/shared/types/avatar';

/** The AI somebody chose for the World, or while that one is gone or cannot use apps, the one that answers new chats. */
export async function readAvatarWorkModel(models: Model[]): Promise<AvatarWorldSnapshot['workModel']> {
  const [chosen, agents] = await Promise.all([
    loadItem<{ modelId: string } | null>(StorageKey.AVATAR_WORLD, null),
    flowService.loadFlows().catch(() => []),
  ]);
  const model = answersNewChats(models, chosen?.modelId, newChatAiOf(agents));
  return model ? { modelId: model.id, label: model.displayName || model.name } : null;
}

export async function chooseAvatarWorkModel({ id }: Model): Promise<void> {
  await saveItem(StorageKey.AVATAR_WORLD, { modelId: id });
}
