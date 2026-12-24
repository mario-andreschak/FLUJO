const TYPING_PAUSE_MS = 600;
const TRY_AGAIN_MS = 5_000;

/** Somebody else changed the thing in the meantime. Every try reads it anew, so the next one goes through. */
const CHANGED_MEANWHILE = new Set<unknown>(['PERSONA_CHANGED', 'PERSONA_WORK_ITEM_CHANGED', 'memory_changed']);

const partOf = (cause: unknown, key: 'status' | 'code'): unknown => (
  cause && typeof cause === 'object' && key in cause ? (cause as Record<string, unknown>)[key] : undefined
);

/** FLUJO did not answer or is not able to right now, which passes; otherwise it said no. */
export function mayWorkLater(cause: unknown): boolean {
  const status = partOf(cause, 'status');
  return typeof status !== 'number' || status >= 500 || status === 408 || status === 429
    || CHANGED_MEANWHILE.has(partOf(cause, 'code'));
}

let reasonsToStay = 0;
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

/** The browser asks before this window is closed, until the returned function is called. */
export function warnBeforeLeaving(): () => void {
  reasonsToStay += 1;
  if (reasonsToStay === 1) window.addEventListener('beforeunload', warn);
  return () => {
    reasonsToStay -= 1;
    if (reasonsToStay === 0) window.removeEventListener('beforeunload', warn);
  };
}

export interface SaveWay<T> {
  save: (value: T) => Promise<unknown>;
  ready: (value: T) => boolean;
  /** Half of what is typed would count already, so only leaving the field saves it. */
  onlyWhenLeft?: boolean;
}

export interface UnsavedValue<T> {
  value: T;
  failure: unknown;
}

interface Entry {
  draft: UnsavedValue<unknown> | null;
  way: SaveWay<unknown>;
  shown: boolean;
  earlier: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  allowLeaving: () => void;
}

const entries = new Map<string, Entry>();
const watchers = new Set<() => void>();
const announce = () => watchers.forEach((watcher) => watcher());

function forget(key: string, entry: Entry): void {
  clearTimeout(entry.timer);
  entry.draft = null;
  entry.allowLeaving();
  entries.delete(key);
}

async function store(key: string, entry: Entry, draft: Entry['draft']): Promise<void> {
  if (!draft || entry.draft !== draft || !entry.way.ready(draft.value)) return;
  try {
    await entry.way.save(draft.value);
    if (entry.draft === draft) forget(key, entry);
  } catch (cause) {
    if (entry.draft !== draft) return;
    entry.draft = { value: draft.value, failure: cause };
    if (mayWorkLater(cause)) entry.timer = setTimeout(() => send(key, entry), TRY_AGAIN_MS);
    else if (!entry.shown && partOf(cause, 'status') === 404) forget(key, entry);
  }
  announce();
}

/** Later values wait for earlier ones, so the newest is stored last. */
function send(key: string, entry: Entry): void {
  clearTimeout(entry.timer);
  const { draft } = entry;
  entry.earlier = entry.earlier.then(() => store(key, entry, draft));
}

/**
 * What a person typed or chose and FLUJO has not stored yet. It is kept outside the page, so closing a panel or going
 * to another page of FLUJO loses nothing: it is stored after a pause in typing, and tried again while that can help.
 */
export const unsavedValues = {
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  get: (key: string): UnsavedValue<unknown> | undefined => entries.get(key)?.draft ?? undefined,
  hasFailed: (keyStart: string): boolean => (
    [...entries].some(([key, { draft }]) => key.startsWith(keyStart) && Boolean(draft?.failure))
  ),
  change<T>(key: string, value: T, way: SaveWay<T>): void {
    const entry: Entry = entries.get(key) ?? {
      draft: null, way: way as SaveWay<unknown>, shown: true, earlier: Promise.resolve(), allowLeaving: warnBeforeLeaving(),
    };
    entries.set(key, entry);
    entry.draft = { value, failure: null };
    clearTimeout(entry.timer);
    if (!way.onlyWhenLeft) entry.timer = setTimeout(() => send(key, entry), TYPING_PAUSE_MS);
    announce();
  },
  /** Stores it now instead of after a pause in typing. */
  flush(key: string): void {
    const entry = entries.get(key);
    if (entry) send(key, entry);
  },
  /** The field stands on the page; from now on its own way of saving counts. */
  show<T>(key: string, way: SaveWay<T>): () => void {
    const kept = entries.get(key);
    if (kept) Object.assign(kept, { way, shown: true });
    return () => {
      const entry = entries.get(key);
      if (entry) entry.shown = false;
      unsavedValues.flush(key);
    };
  },
};
