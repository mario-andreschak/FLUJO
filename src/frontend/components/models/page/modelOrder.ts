import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Move } from '@/frontend/components/shared/list/moves';
import type { Translator } from '@/frontend/i18n/core';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { isBroken, type ModelState } from './modelState';

export const nameOfModel = (model: Pick<Model, 'name' | 'displayName'>): string => model.displayName || model.name;

export const folderOf = (model: Model): string => model.folder?.trim() ?? '';

const STATES = ['problem', 'usedUp', 'away', 'unsaved', 'ready'] as const;
type StateGroup = typeof STATES[number];

function stateGroupOf(state: ModelState | undefined): StateGroup {
  if (isBroken(state) || state?.kind === 'noMachine' || state?.kind === 'noTools') return 'problem';
  return state?.kind === 'usedUp' || state?.kind === 'away' || state?.kind === 'unsaved' ? state.kind : 'ready';
}

/** How the list of AIs can be searched, filtered, sorted and put together. */
export function modelLens(t: Translator, { nameOf, lineOf, sizeOf, stateOf }: {
  /** Tells it apart from others with the same name. */
  nameOf: (model: Model) => string;
  /** Whose plan or key it uses, or where it runs. */
  lineOf: (model: Model) => string;
  sizeOf: (model: Model) => string;
  stateOf: (model: Model) => ModelState | undefined;
}): Lens<Model> {
  const connectionIn = (model: Model) => ({ key: lineOf(model), label: lineOf(model) });
  const sizeIn = (model: Model) => ({ key: String(model.contextWindow ?? ''), label: sizeOf(model) });
  const stateIn = (model: Model) => ({ key: stateGroupOf(stateOf(model)), label: t(`aiModels.filter.${stateGroupOf(stateOf(model))}`) });
  const bySize = (a: Model, b: Model) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
  return {
    idOf: ({ id }) => id,
    nameOf,
    textsOf: model => [nameOfModel(model), model.name, lineOf(model)],
    folderOf,
    isStarred: ({ favorite }) => favorite === true,
    facets: [
      { key: 'state', label: t('ui.list.filter.state'), valuesOf: model => [stateIn(model)], order: STATES, quick: ['problem', 'usedUp', 'unsaved'] },
      { key: 'connection', label: t('aiModels.filter.connection'), valuesOf: model => [connectionIn(model)] },
      { key: 'size', label: t('aiModels.filter.size'), valuesOf: model => [sizeIn(model)] },
    ],
    sorts: [{ key: 'size', label: t('aiModels.filter.size'), compare: bySize }],
    groups: [
      { key: 'connection', label: t('aiModels.filter.connection'), of: connectionIn },
      { key: 'state', label: t('ui.list.filter.state'), of: stateIn, order: STATES },
    ],
  };
}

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
