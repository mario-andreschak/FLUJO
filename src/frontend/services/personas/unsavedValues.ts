import { accessWatch } from '@/frontend/access/accessWatch';

const TYPING_PAUSE_MS = 600;
const TRY_AGAIN_MS = 5_000;

const statusOf = (cause: unknown): unknown => (
  cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined
);

const codeOf = (cause: unknown): unknown => (
  cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
);

/** FLUJO did not answer, waits for its password or is not able to right now, which passes; otherwise it said no. */
export function mayWorkLater(cause: unknown): boolean {
  const status = statusOf(cause);
  return typeof status !== 'number' || status >= 500 || [408, 423, 429].includes(status);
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
  /** `before` is what was stored last as far as this window knows, to tell its changes from those of others. */
  save: (value: T, before: T) => Promise<unknown>;
  /** Whether it can be saved. What cannot is dropped when its field goes away. */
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
  before: unknown;
  way: SaveWay<unknown>;
  shown: boolean;
  earlier: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  allowLeaving?: () => void;
}

const entries = new Map<string, Entry>();
const watchers = new Set<() => void>();
const announce = () => watchers.forEach((watcher) => watcher());

/** Nothing but another value helps, and only the person at the field can give one. */
const isRefused = (failure: unknown): boolean => Boolean(failure) && !mayWorkLater(failure) && codeOf(failure) !== 'TEAM_VIEW_ONLY';

function askBeforeLeaving(entry: Entry): void {
  if (entry.draft && (entry.shown || !isRefused(entry.draft.failure))) {
    entry.allowLeaving ??= warnBeforeLeaving();
    return;
  }
  entry.allowLeaving?.();
  entry.allowLeaving = undefined;
}

function forget(key: string, entry: Entry): void {
  clearTimeout(entry.timer);
  entry.draft = null;
  askBeforeLeaving(entry);
  entries.delete(key);
}

async function store(key: string, entry: Entry, draft: Entry['draft']): Promise<void> {
  if (!draft || entry.draft !== draft || !entry.way.ready(draft.value)) return;
  try {
    await entry.way.save(draft.value, entry.before);
    entry.before = draft.value;
    if (entry.draft === draft) forget(key, entry);
  } catch (cause) {
    if (entry.draft !== draft) return;
    entry.draft = { value: draft.value, failure: cause };
    const sendLater = () => { entry.timer = setTimeout(() => send(key, entry), TRY_AGAIN_MS); };
    if (mayWorkLater(cause)) sendLater();
    else if (codeOf(cause) === 'TEAM_VIEW_ONLY') void accessWatch.untilMayEdit().then(sendLater);
    else if (!entry.shown && statusOf(cause) === 404) forget(key, entry);
    askBeforeLeaving(entry);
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
  change<T>(key: string, value: T, way: SaveWay<T>, stored: T): void {
    const entry: Entry = entries.get(key) ?? {
      draft: null, before: stored, way: way as SaveWay<unknown>, shown: true, earlier: Promise.resolve(),
    };
    entries.set(key, entry);
    entry.draft = { value, failure: null };
    askBeforeLeaving(entry);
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
    if (kept) {
      Object.assign(kept, { way, shown: true });
      askBeforeLeaving(kept);
    }
    return () => {
      const entry = entries.get(key);
      if (!entry) return;
      entry.shown = false;
      if (!entry.draft || entry.way.ready(entry.draft.value)) {
        send(key, entry);
        return;
      }
      forget(key, entry);
      announce();
    };
  },
};
