"use client";

import { onWorkspaceChanged, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { CHANGE_TOPICS, type ChangedWord, type ChangeHello, type ChangeTopic } from '@/shared/types/changes';

/**
 * One connection of this window on which FLUJO says what changed (`GET /api/changes`), shared by
 * everything on the page. It is open while something watches and the window can be seen. When it
 * breaks or falls silent it is opened again with longer and longer pauses; until FLUJO answers
 * again, each try also lets the page read for itself, so it stays right without the connection.
 */
interface Watcher {
  topics: readonly ChangeTopic[];
  changed: () => void;
}

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 60_000;
/** Until FLUJO has said how often it sends a sign of life. */
const PATIENCE_MS = 30_000;

const watchers = new Set<Watcher>();
let source: EventSource | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let life: string | undefined;
let upToDateAt = 0;
let patience = PATIENCE_MS;
let failures = 0;
let stopWatchingWindow: (() => void) | undefined;

function tell(topics: readonly ChangeTopic[]): void {
  for (const watcher of [...watchers]) if (watcher.topics.some((topic) => topics.includes(topic))) watcher.changed();
}

function heard(): void {
  upToDateAt = Date.now();
  clearTimeout(timer);
  timer = setTimeout(broke, patience);
}

function open(): void {
  const query = new URLSearchParams({ ago: String(Math.max(0, Date.now() - upToDateAt)), ...(life ? { life } : {}) });
  const opened = new EventSource(withWorkspaceUrl(`/api/changes?${query}`));
  source = opened;
  clearTimeout(timer);
  timer = setTimeout(broke, patience);
  opened.addEventListener('hello', (event) => {
    const hello = JSON.parse((event as MessageEvent<string>).data) as ChangeHello;
    life = hello.life;
    patience = hello.pingEvery * 3;
    failures = 0;
    heard();
    tell(hello.topics);
  });
  opened.addEventListener('changed', (event) => {
    heard();
    tell((JSON.parse((event as MessageEvent<string>).data) as ChangedWord).topics);
  });
  opened.addEventListener('ping', heard);
  opened.onerror = broke;
}

function close(): void {
  clearTimeout(timer);
  timer = undefined;
  source?.close();
  source = undefined;
}

function broke(): void {
  close();
  const pause = Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** failures);
  failures += 1;
  timer = setTimeout(() => {
    if (failures > 1) tell(CHANGE_TOPICS);
    open();
  }, pause);
}

function look(): void {
  const wanted = watchers.size > 0 && document.visibilityState !== 'hidden';
  if (!wanted) close();
  else if (!source && timer === undefined) open();
}

function watchWindow(): () => void {
  const offline = onWorkspaceChanged(() => {
    close();
    life = undefined;
    upToDateAt = Date.now();
    look();
    tell(CHANGE_TOPICS);
  });
  document.addEventListener('visibilitychange', look);
  return () => {
    offline();
    document.removeEventListener('visibilitychange', look);
  };
}

/**
 * Calls `refresh` after one of `topics` changed. It is never called while its last call still runs,
 * and starts at most once in `apartMs`; changes in between lead to one more call.
 * The caller reads for itself when it starts. Returns the function that ends it.
 */
export function watchChanges(topics: readonly ChangeTopic[], refresh: () => unknown, apartMs: number): () => void {
  let startedAt = Date.now();
  let running = false;
  let again = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const run = async () => {
    next = undefined;
    running = true;
    startedAt = Date.now();
    try {
      await refresh();
    } catch {
      // The page shows its own error; the next change tries again.
    }
    running = false;
    if (again) soon();
  };
  const soon = () => {
    again = running;
    if (running || ended) return;
    next ??= setTimeout(() => { void run(); }, Math.max(0, startedAt + apartMs - Date.now()));
  };
  const watcher: Watcher = { topics, changed: soon };
  if (watchers.size === 0) {
    if (!source) upToDateAt = Date.now();
    stopWatchingWindow = watchWindow();
  }
  watchers.add(watcher);
  look();
  return () => {
    ended = true;
    clearTimeout(next);
    watchers.delete(watcher);
    if (watchers.size > 0) return;
    stopWatchingWindow?.();
    close();
  };
}
