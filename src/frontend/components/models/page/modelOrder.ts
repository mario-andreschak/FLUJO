import { putBackIn, type Move } from '@/frontend/components/shared/list/moves';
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

/** What takes one move back, in the order it has to happen. Whatever else was moved since `before` stays where it is. */
export function changesBack(now: readonly Model[], before: readonly Model[], { ids, folder, near }: Move): { id: string; changes: ModelChanges }[] {
  const idsOf = (models: readonly Model[]) => models.map(({ id }) => id);
  const order = putBackIn(idsOf(now), idsOf(before), ids);
  return order.flatMap((id, at) => {
    const model = ids.includes(id) ? before.find(one => one.id === id) : undefined;
    if (!model) return [];
    return [{ id, changes: { ...(near ? { before: order[at + 1] ?? null } : {}), ...(folder === undefined ? {} : { folder: folderOf(model) || null }) } }];
  }).reverse();
}
