import type { Move } from '@/frontend/components/shared/list/moves';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';

export const nameOfModel = (model: Pick<Model, 'name' | 'displayName'>): string => model.displayName || model.name;

export const folderOf = (model: Model): string => model.folder?.trim() ?? '';

/** What a move changes, one AI after the other. The saved order itself says which one answers new chats. */
export function changesOfMove(models: readonly Model[], { ids, folder, near }: Move): { id: string; changes: ModelChanges }[] {
  const others = models.filter(({ id }) => !ids.includes(id));
  const at = near ? others.findIndex(({ id }) => id === near.id) : -1;
  const isFirstAlready = near?.side === 'above' && ids.length === 1 && ids[0] === near.id;
  const before = isFirstAlready ? { before: near.id } : near && at >= 0 ? { before: near.side === 'above' ? near.id : others[at + 1]?.id ?? null } : {};
  return ids.flatMap(id => {
    const model = models.find(one => one.id === id);
    const filed = model && folder !== undefined && folderOf(model) !== folder ? { folder: folder || null } : {};
    const changes = { ...before, ...filed };
    return model && Object.keys(changes).length ? [{ id, changes }] : [];
  });
}

/** What takes a move back, in the order it has to happen. */
export function changesBack(models: readonly Model[], ids: readonly string[]): { id: string; changes: ModelChanges }[] {
  return models.flatMap((model, at) => ids.includes(model.id) ? [{ id: model.id, changes: { before: models[at + 1]?.id ?? null, folder: folderOf(model) || null } }] : []).reverse();
}
