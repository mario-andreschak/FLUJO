import { workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';

interface Kept { value: unknown; at: number }

const host = globalThis as typeof globalThis & { __flujoKeptSettings?: Map<string, Kept> };
const kept = host.__flujoKeptSettings ??= new Map();
registerWorkspaceCache(kept);

/** A setting that is needed often, so it is read from the disk only every `forMs`. What was saved counts at once. */
export function keptSetting<T>(name: string, forMs: number, read: () => Promise<T>) {
  const key = () => workspaceCacheKey('kept-setting', name);
  const keep = (value: T) => { kept.set(key(), { value, at: Date.now() }); };
  return {
    async get(): Promise<T> {
      const before = kept.get(key());
      if (before && Date.now() - before.at < forMs) return before.value as T;
      const value = await read();
      const now = kept.get(key());
      if (now && now !== before) return now.value as T;
      keep(value);
      return value;
    },
    /** Call it with what was saved: a read that began earlier and ends later never brings the old value back. */
    saved: keep,
    forget() { kept.delete(key()); },
  };
}
