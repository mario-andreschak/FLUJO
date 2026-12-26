import type { ShownValues, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';

interface SharedValueChange {
  action: 'setAll';
  variables: Record<string, unknown>;
  remove?: string[];
  renames?: Record<string, string>;
  /** The revision of each value the person saw. */
  seen?: Record<string, string | null>;
}

/** `apps` start with a value this person wanted to change. */
class SharedValuesRefused extends Error {
  constructor(message: string, readonly code?: string, readonly apps?: string[]) { super(message); }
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
  const { variables, current, error, code, apps } = await answer.json().catch(() => ({}));
  if (answer.ok) return variables;
  if (code === 'VALUES_CHANGED_MEANWHILE') throw new ValuesChanged(current);
  throw new SharedValuesRefused(error ?? `HTTP ${answer.status}`, code, apps);
}
