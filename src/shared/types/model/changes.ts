import type { Model } from './model';

/**
 * Some fields of a saved AI model; `null` removes a field. `before` moves the model in front
 * of that one in the list, or to its end with `null`. The first one answers new chats.
 */
export type ModelChanges = { [Field in keyof Omit<Model, 'id'>]?: Model[Field] | null }
  & { before?: string | null; keyChosenHere?: boolean };

/** What the page asks for. `forSameKey`: the new key counts for every AI of this service that has the same one now. */
export type ModelChangeRequest = ModelChanges & { forSameKey?: boolean };

export function changedModel(saved: Model, { before: _before, ...changes }: ModelChanges): Model {
  const named = Object.fromEntries(Object.entries(changes).map(([field, value]) => [field, value ?? undefined]));
  return { ...saved, ...named, id: saved.id };
}

export function movedBefore<Item extends { id: string }>(items: readonly Item[], id: string, before: string | null): Item[] {
  const moved = items.find(item => item.id === id);
  if (!moved || before === id) return [...items];
  const others = items.filter(item => item.id !== id);
  const at = others.findIndex(item => item.id === before);
  others.splice(at < 0 ? others.length : at, 0, moved);
  return others;
}
