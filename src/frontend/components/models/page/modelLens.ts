import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Translator } from '@/frontend/i18n/core';
import type { Model } from '@/shared/types/model';
import { folderOf, nameOfModel } from './modelOrder';
import { isBroken, type ModelState } from './modelState';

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
