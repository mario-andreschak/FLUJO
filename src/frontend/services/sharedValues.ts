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
