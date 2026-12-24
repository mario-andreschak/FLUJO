"use client";

import { onWorkspaceChanged, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { CHANGE_TOPICS, type ChangeTopic, type ChangeWord } from '@/shared/types/changes';
import type { ChatPageWord } from '@/shared/types/chatPage';

/**
 * One connection of this window on which FLUJO says what changed (`GET /v1/chat/stream`), shared by
 * everything on the page. It is open while something watches and the window can be seen. When it
 * breaks or falls silent it is opened again with longer and longer pauses; until FLUJO answers
 * again, each try also lets the page read for itself, so it stays right without the connection.
 */
interface Watcher {
  topics: () => readonly ChangeTopic[];
  changed: () => void;
  seen: () => void;
}

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 60_000;
/** Until FLUJO has said how often it sends a sign of life. */
const PATIENCE_MS = 30_000;
/** A word about something this recent may still have been on its way when the last connection ended. */
const ON_ITS_WAY_MS = 2_000;

const watchers = new Set<Watcher>();
let source: EventSource | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let upToDateAt = 0;
let patience = PATIENCE_MS;
let failures = 0;
let stopWatchingWindow: (() => void) | undefined;

const isHidden = () => document.visibilityState === 'hidden';
const pauseAfter = (failed: number, first: number) => Math.min(Math.max(first, LONGEST_PAUSE_MS), first * 2 ** failed);

function tell(topics: readonly ChangeTopic[]): void {
  for (const watcher of [...watchers]) if (watcher.topics().some((topic) => topics.includes(topic))) watcher.changed();
}

function waitForAWord(): void {
  clearTimeout(timer);
  timer = setTimeout(broke, patience);
}

function heard(): void {
  upToDateAt = Date.now();
  waitForAWord();
}

type Word = ChangeWord | Extract<ChatPageWord, { type: 'hello' | 'ping' }>;

function hear(word: Word): void {
  switch (word.type) {
    case 'hello':
      patience = word.data.pingEvery * 2;
      failures = 0;
      waitForAWord();
      return;
    case 'unchanged': {
      const missed = Date.now() - upToDateAt + ON_ITS_WAY_MS;
      heard();
      tell(CHANGE_TOPICS.filter((topic) => word.data[topic] < missed));
      return;
    }
    case 'changed':
      heard();
      tell(word.data.topics);
      return;
    case 'ping':
      heard();
  }
}

function open(): void {
  source = new EventSource(withWorkspaceUrl('/v1/chat/stream?changes=only'));
  waitForAWord();
  for (const type of ['hello', 'unchanged', 'changed', 'ping'] satisfies Array<Word['type']>) {
    source.addEventListener(type, (event) => hear({ type, data: JSON.parse((event as MessageEvent<string>).data) } as Word));
  }
  source.onerror = broke;
}

function close(): void {
  clearTimeout(timer);
  timer = undefined;
  source?.close();
  source = undefined;
}

function broke(): void {
  close();
  timer = setTimeout(() => {
    if (failures > 1) tell(CHANGE_TOPICS);
    open();
  }, pauseAfter(failures, FIRST_PAUSE_MS));
  failures += 1;
}

function look(): void {
  if (watchers.size === 0 || isHidden()) close();
  else if (!source && timer === undefined) open();
}

function watchWindow(): () => void {
  const onVisibility = () => {
    look();
    if (!isHidden()) for (const watcher of [...watchers]) watcher.seen();
  };
  const stopWorkspace = onWorkspaceChanged(() => {
    close();
    upToDateAt = Date.now();
    look();
    tell(CHANGE_TOPICS);
  });
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopWorkspace();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/**
 * Calls `read` now and after each change of one of the `topics` it is about then: never while its last call still runs,
 * and at most once in `apartMs`; changes in between lead to one more call. When `read` fails or
 * answers `false` it is called again after longer and longer pauses. Returns the function that ends it.
 */
export function keepUpToDate(topics: () => readonly ChangeTopic[], read: () => unknown, apartMs: number): () => void {
  let startedAt = 0;
  let running = false;
  let again = false;
  let waitsToBeSeen = false;
  let ended = false;
  let failed = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    running = true;
    again = false;
    startedAt = Date.now();
    let answer: unknown;
    try {
      answer = await read();
    } catch {
      answer = false;
    }
    running = false;
    failed = answer === false ? failed + 1 : 0;
    if (again || failed > 0) changed();
  };
  const changed = () => {
    if (ended) return;
    if (running) {
      again = true;
      return;
    }
    next ??= setTimeout(() => {
      next = undefined;
      if (isHidden()) waitsToBeSeen = true;
      else void run();
    }, Math.max(0, startedAt + pauseAfter(Math.max(0, failed - 1), apartMs) - Date.now()));
  };
  const seen = () => {
    if (!waitsToBeSeen) return;
    waitsToBeSeen = false;
    changed();
  };
  const watcher: Watcher = { topics, changed, seen };
  if (watchers.size === 0) {
    upToDateAt = Date.now();
    failures = 0;
    stopWatchingWindow = watchWindow();
  }
  watchers.add(watcher);
  look();
  void run();
  return () => {
    ended = true;
    clearTimeout(next);
    if (!watchers.delete(watcher) || watchers.size > 0) return;
    stopWatchingWindow?.();
    close();
  };
}
