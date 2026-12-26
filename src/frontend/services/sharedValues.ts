import { RequestError } from '@/frontend/utils/request';
import type { ShownValues, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';

interface SharedValueChange {
  action: 'setAll';
  variables: Record<string, unknown>;
  remove?: string[];
  renames?: Record<string, string>;
  /** The revision of each value the person saw. */
  seen?: Record<string, string | null>;
}

/** Others changed the same values, so nothing was saved. `current` is what is there now. */
export class ValuesChanged extends Error {
  constructor(readonly current: ValuesChangedMeanwhile['current']) {
    super('The values were changed meanwhile');
    this.name = 'ValuesChanged';
  }
}

/** Saves values that apps, AIs and agents share, and returns all as they are now. */
export async function changeSharedValues(change: SharedValueChange): Promise<ShownValues> {
  const answer = await fetch('/api/env', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  if (answer.ok) return (await answer.json()).variables;
  const refused = await answer.json().catch(() => ({}));
  if (refused.code === 'VALUES_CHANGED_MEANWHILE') throw new ValuesChanged(refused.current);
  throw new RequestError(refused, answer.status);
}
