import type { FleetCopyItemKind } from '@/shared/types/fleet';
import { FleetError } from './errors';

/** What each kind of item is called for people. */
export const KIND_WORDS: Record<FleetCopyItemKind, string> = {
  model: 'AI model', 'mcp-server': 'app', flow: 'agent', persona: 'agent with memory', login: 'login', setting: 'setting',
};

export interface Named {
  id: string;
  names: ReadonlyArray<string | undefined>;
}

/** The id of the item called `wanted` (its id, or a name in any case). Says what there is when nothing or too much fits. */
export function idByName(kind: FleetCopyItemKind, wanted: string, items: readonly Named[]): string {
  const key = wanted.trim().toLowerCase();
  const exact = items.find(item => item.id === wanted.trim());
  if (exact) return exact.id;
  const found = items.filter(item => item.names.some(name => name?.trim().toLowerCase() === key));
  if (found.length === 1) return found[0].id;
  const list = (of: readonly Named[]) => of.map(item => `"${item.names.find(Boolean) ?? item.id}" (${item.id})`).join(', ') || 'none';
  if (found.length > 1) {
    throw FleetError.of('INVALID_REQUEST', `Several items of the kind "${KIND_WORDS[kind]}" are called "${wanted}".`, { action: `Use the id: ${list(found)}.` });
  }
  throw FleetError.of('INVALID_REQUEST', `There is no ${KIND_WORDS[kind]} called "${wanted}".`, { action: `Pick one of these: ${list(items)}.` });
}
