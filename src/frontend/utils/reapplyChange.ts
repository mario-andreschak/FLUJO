function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `current` with only what differs between `before` and `after` changed, field by field. */
export function reapplyChange<T>(before: T, after: T, current: T): T {
  if (JSON.stringify(before) === JSON.stringify(after)) return current;
  if (!isObject(after) || !isObject(current)) return after;
  const base: Record<string, unknown> = isObject(before) ? before : {};
  const merged = Object.keys({ ...base, ...after, ...current })
    .map(key => [key, reapplyChange<unknown>(base[key], after[key], current[key])] as const);
  return Object.fromEntries(merged.filter(([, value]) => value !== undefined)) as T;
}
