'use client';

import { useCallback, useState } from 'react';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';

function read<Value>(key: string): Value | undefined {
  try {
    const kept = window.sessionStorage.getItem(key);
    return kept === null ? undefined : JSON.parse(kept) as Value;
  } catch {
    return undefined;
  }
}

/** Without its storage the browser keeps it as long as the page is open, like any other state. */
function write(key: string, value: unknown): void {
  try {
    if (value === undefined) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* see above */ }
}

type Change<Value> = Value | undefined | ((now: Value | undefined) => Value | undefined);

/**
 * What a person began to write in a small form. It is still there after the form was closed, after a look at another
 * page and after a reload, until it was sent: then it is set to `undefined`. Each `name` needs a component of its own.
 */
export function useKeptHere<Value>(name: string): [value: Value | undefined, keep: (change: Change<Value>) => void] {
  const key = workspaceLocalStorageKey(`flujo-written:${name}`);
  const [value, setValue] = useState(() => read<Value>(key));
  const keep = useCallback((change: Change<Value>) => setValue((now) => {
    const next = change instanceof Function ? change(now) : change;
    write(key, next);
    return next;
  }), [key]);
  return [value, keep];
}
