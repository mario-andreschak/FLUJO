import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';

/** One choice for what the list shows and how it is grouped. */
export const MODEL_VIEWS = ['order', 'name', 'connection', 'size'] as const;
export type ModelView = typeof MODEL_VIEWS[number];

export interface ModelSection {
  /** Missing for the ones above all headings. */
  title?: string;
  models: Model[];
}

export const nameOfModel = (model: Pick<Model, 'name' | 'displayName'>): string => model.displayName || model.name;

export const folderOf = (model: Model): string => model.folder?.trim() ?? '';

function grouped(models: readonly Model[], titleOf: (model: Model) => string): ModelSection[] {
  const groups = new Map<string, Model[]>();
  for (const model of models) {
    const title = titleOf(model);
    const group = groups.get(title);
    if (group) group.push(model);
    else groups.set(title, [model]);
  }
  return [...groups].map(([title, items]) => ({ title, models: items }));
}

/** The first one stands on top. Then come the starred ones, the others, and the folders. */
export function inOrder([first, ...others]: readonly Model[]): ModelSection[] {
  if (!first) return [];
  const starredFirst = [...others.filter(({ favorite }) => favorite), ...others.filter(({ favorite }) => !favorite)];
  const folders = grouped(starredFirst.filter(folderOf), folderOf)
    .sort((a, b) => a.title!.localeCompare(b.title!, undefined, { sensitivity: 'base', numeric: true }));
  return [{ models: [first, ...starredFirst.filter(model => !folderOf(model))] }, ...folders];
}

export function sectionsOf(
  models: readonly Model[],
  view: ModelView,
  { connectionOf, sizeOf }: { connectionOf: (model: Model) => string; sizeOf: (model: Model) => string },
): ModelSection[] {
  const byName = (a: Model, b: Model) => nameOfModel(a).localeCompare(nameOfModel(b), undefined, { sensitivity: 'base', numeric: true });
  switch (view) {
    case 'order': return inOrder(models);
    case 'name': return models.length ? [{ models: [...models].sort(byName) }] : [];
    case 'connection': return grouped([...models].sort(byName), connectionOf)
      .sort((a, b) => a.title!.localeCompare(b.title!, undefined, { sensitivity: 'base' }));
    case 'size': return grouped(
      [...models].sort((a, b) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0) || byName(a, b)),
      sizeOf,
    );
  }
}

/** The one a step up or down goes past. A step never leaves the starred ones or the folder without a word. */
export function neighbourOf(sections: readonly ModelSection[], model: Model, direction: -1 | 1): Model | undefined {
  const items = sections.find(({ models }) => models.some(({ id }) => id === model.id))?.models ?? [];
  return items[items.findIndex(({ id }) => id === model.id) + direction];
}

/**
 * What changes when `moved` is put next to `target`: its place, and whether it is starred and in which
 * folder, because the list shows those together. Being on top is a place of its own and changes neither.
 */
export function placedNextTo(models: readonly Model[], moved: Model, target: Model, side: 'above' | 'below'): ModelChanges {
  const others = models.filter(({ id }) => id !== moved.id);
  const isFirst = target.id === models[0]?.id;
  if (isFirst && side === 'above') return { before: target.id };
  if (isFirst) {
    const next = inOrder(others)[0].models[1];
    if (next) return placedNextTo(models, moved, next, 'above');
  }
  const at = others.findIndex(({ id }) => id === target.id);
  const before = side === 'above' ? target.id : others[at + 1]?.id ?? null;
  return isFirst
    ? { before, favorite: null, folder: null }
    : { before, favorite: target.favorite ?? null, folder: folderOf(target) || null };
}
