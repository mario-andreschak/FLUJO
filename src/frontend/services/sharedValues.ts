import { answerOf, RequestError } from '@/frontend/utils/request';
import type { ShownValues, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';
import type { WaitingValue } from '@/shared/types/valuePlaces';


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

/** The shared values that wait for a yes before they go to a new place. */
export async function loadWaitingValues(): Promise<WaitingValue[]> {
  const { waiting } = await answerOf<{ waiting?: WaitingValue[] }>(await fetch('/api/env/places'));
  return waiting ?? [];
}

/** Says whether a shared value may go to this place. */
export async function answerWaitingValue({ value, kind, address }: WaitingValue, mayGo: boolean): Promise<void> {
  await answerOf(await fetch('/api/env/places', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value, kind, address, mayGo }),
  }));
}
