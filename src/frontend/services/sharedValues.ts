import type { WaitingValue } from '@/shared/types/valuePlaces';

type SharedValueChange =
  | { action: 'setAll'; variables: Record<string, unknown>; remove?: string[]; renames?: Record<string, string> }
  | { action: 'delete'; key: string };

/** `apps` start with a value this person wanted to change. */
class SharedValuesRefused extends Error {
  constructor(message: string, readonly code?: string, readonly apps?: string[]) { super(message); }
}

/** Saves values that apps, AIs and agents share. */
export async function changeSharedValues(change: SharedValueChange): Promise<void> {
  const answer = await fetch('/api/env', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  if (answer.ok) return;
  const { error, code, apps } = await answer.json().catch(() => ({}));
  throw new SharedValuesRefused(error ?? `HTTP ${answer.status}`, code, apps);
}

/** The shared values that wait for a yes before they go to a new place. */
export async function loadWaitingValues(): Promise<WaitingValue[]> {
  const answer = await fetch('/api/env/places');
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  return (await answer.json()).waiting ?? [];
}

/** Says whether a shared value may go to this place. */
export async function answerWaitingValue({ value, kind, address }: WaitingValue, mayGo: boolean): Promise<void> {
  const answer = await fetch('/api/env/places', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value, kind, address, mayGo }),
  });
  if (!answer.ok) throw new Error((await answer.json().catch(() => ({}))).error ?? `HTTP ${answer.status}`);
}
