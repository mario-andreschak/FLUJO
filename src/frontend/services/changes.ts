"use client";

import { serverSaysItIs } from './serverClock';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import { onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';
import { CHANGE_TOPICS, type ChangeTopic } from '@/shared/types/changes';
import { listen, type HeardWord } from './oneStream';
import { answeredBy } from './pageBuild';
import { reach } from './reach';

/**
 * What FLUJO says changed, for everything on the page. The window listens while something watches and
 * it can be seen. When the connection breaks or falls silent it listens again after longer and longer
 * pauses; until FLUJO answers again, each try also lets the page read for itself, so it stays right
 * without the connection. How long the window may hear nothing before it asks whether FLUJO can be reached at all
 * is measured by the signs of life FLUJO sends.
 */
interface Watcher {
  topics: () => readonly ChangeTopic[];
  changed: () => void;
  readSoon: () => void;
  /** FLUJO answers again. `cameBack`: the connection was broken until now. */
  reachable: (cameBack: boolean) => void;
  seen: () => void;
}

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 60_000;
const PATIENCE_MS = 30_000;
/** A word about something this recent may still have been on its way when the last connection ended. */
const ON_ITS_WAY_MS = 2_000;
/** After a failure everything asks again after the same pauses, however rarely it is read otherwise. */
const RETRY_MS = 2_000;

const returns = new Set<() => void>();

const isHidden = () => document.visibilityState === 'hidden';
const pauseAfter = (failed: number, first: number) => Math.min(Math.max(first, LONGEST_PAUSE_MS), first * 2 ** failed);

interface Channel {
  watchers: Set<Watcher>;
  add(watcher: Watcher): () => void;
  tryAtOnce(): void;
}

function makeChannel(workspace?: string, onEmpty?: () => void): Channel {
  const isMain = workspace === undefined;
  const watchers = new Set<Watcher>();
  let stopHearing: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let upToDateAt = 0;
  let signOfLifeEvery = 2_000;
  let saidHello = false;
  let failures = 0;
  let stopWatchingWindow: (() => void) | undefined;

  function tell(topics: readonly ChangeTopic[]): void {
    for (const watcher of [...watchers]) if (watcher.topics().some((topic) => topics.includes(topic))) watcher.changed();
  }

  function expectWord(): void {
    if (!isMain) return;
    reach.expectWord(signOfLifeEvery * 1.5, (cameBack) => {
      if (cameBack) tryAtOnce();
      else if (saidHello) broke();
      else expectWord();
    });
  }

  function waitForAWord(): void {
    clearTimeout(timer);
    timer = setTimeout(broke, PATIENCE_MS);
    expectWord();
  }

  const askWhetherItIsThere = () => {
    if (!isMain) return;
    void reach.ask((cameBack) => {
      if (cameBack) tryAtOnce();
      else if (stopHearing) expectWord();
    });
  };

  function sayItIsBack(cameBack: boolean): void {
    for (const watcher of [...watchers]) watcher.reachable(cameBack);
    if (isMain && cameBack) for (const back of [...returns]) back();
  }

  function heard(): void {
    upToDateAt = Date.now();
    waitForAWord();
  }

  function hear(word: HeardWord): void {
    if (isMain) reach.heard();
    switch (word.type) {
      case 'hello': {
        const cameBack = failures > 0;
        if (isMain) {
          reach.close(false);
          serverSaysItIs(word.data.now);
          answeredBy(word.data.build);
        }
        signOfLifeEvery = word.data.pingEvery;
        saidHello = true;
        failures = 0;
        waitForAWord();
        sayItIsBack(cameBack);
        return;
      }
      case 'unchanged': {
        const missed = Date.now() - upToDateAt + ON_ITS_WAY_MS;
        heard();
        tell(CHANGE_TOPICS.filter((topic) => word.data[topic] < missed));
        return;
      }
      case 'changed':
        heard();
        if (isMain && word.data.topics.includes('closed')) reach.close(true);
        if (isMain && word.data.moves) reach.moves(word.data.moves);
        tell(word.data.topics);
        return;
      case 'ping':
        if (isMain) serverSaysItIs(word.data.now);
        heard();
    }
  }

  function open(): void {
    stopHearing = listen({ wish: () => ({ changes: true }), hear, lost: broke }, workspace);
    waitForAWord();
  }

  function close(): void {
    clearTimeout(timer);
    timer = undefined;
    if (isMain) reach.rest();
    stopHearing?.();
    stopHearing = undefined;
    saidHello = false;
  }

  function broke(): void {
    close();
    timer = setTimeout(() => {
      if (failures > 1) for (const watcher of [...watchers]) if (watcher.topics().length > 0) watcher.readSoon();
      open();
    }, pauseAfter(failures, FIRST_PAUSE_MS));
    failures += 1;
    askWhetherItIsThere();
  }

  function look(): void {
    if (watchers.size === 0 || isHidden()) close();
    else if (!stopHearing && timer === undefined) open();
  }

  function tryNow(): void {
    close();
    failures = 0;
    look();
    sayItIsBack(true);
  }

  function watchWindow(): () => void {
    const onVisibility = () => {
      look();
      if (!isHidden()) for (const watcher of [...watchers]) watcher.seen();
    };
    const stopWorkspace = isMain
      ? onWorkspaceChanged(() => {
        close();
        upToDateAt = Date.now();
        look();
        tell(CHANGE_TOPICS);
      })
      : () => undefined;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(ENCRYPTION_UNLOCKED_EVENT, tryNow);
    window.addEventListener('online', tryNow);
    window.addEventListener('offline', askWhetherItIsThere);
    return () => {
      stopWorkspace();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(ENCRYPTION_UNLOCKED_EVENT, tryNow);
      window.removeEventListener('online', tryNow);
      window.removeEventListener('offline', askWhetherItIsThere);
    };
  }

  return {
    watchers,
    tryAtOnce: tryNow,
    add(watcher: Watcher) {
      if (watchers.size === 0) {
        upToDateAt = Date.now();
        failures = 0;
        stopWatchingWindow = watchWindow();
      }
      watchers.add(watcher);
      look();
      return () => {
        if (!watchers.delete(watcher) || watchers.size > 0) return;
        stopWatchingWindow?.();
        close();
        onEmpty?.();
      };
    },
  };
}

const mainChannel = makeChannel();
const workspaceChannels = new Map<string, Channel>();

function channelFor(workspace?: string): Channel {
  if (!workspace) return mainChannel;
  let channel = workspaceChannels.get(workspace);
  if (!channel) {
    channel = makeChannel(workspace, () => workspaceChannels.delete(workspace));
    workspaceChannels.set(workspace, channel);
  }
  return channel;
}

/** What kept FLUJO from answering is over, so no pause is waited out. */
export function tryAtOnce(): void {
  mainChannel.tryAtOnce();
  for (const channel of [...workspaceChannels.values()]) channel.tryAtOnce();
}

/** Calls each time FLUJO answers again after the connection was broken, until the returned function is called. */
export function onCameBack(callback: () => void): () => void {
  returns.add(callback);
  return () => { returns.delete(callback); };
}

export type UpToDateSubscription = (() => void) & { checkAgain: () => void };

/**
 * Calls `read` now and after each change of one of the `topics` it is about then: never while its last call still runs,
 * and at most once in `apartMs`; changes in between lead to one more call. When `read` fails or answers `false` it is
 * called again after longer and longer pauses, which end when FLUJO is heard again or another part of the page can read
 * again. A call from before the connection
 * broke may never be answered, so it is not waited for any more. Returns the function that ends it; its `checkAgain`
 * asks for one more call, like a change does.
 */
export function keepUpToDate(topics: () => readonly ChangeTopic[], read: () => unknown, apartMs: number, workspace?: string): UpToDateSubscription {
  const channel = channelFor(workspace);
  let startedAt = 0;
  let running = false;
  let again = false;
  let waitsToBeSeen = false;
  let ended = false;
  let failed = 0;
  let calls = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    const call = calls += 1;
    running = true;
    again = false;
    startedAt = Date.now();
    let answer: unknown;
    try {
      answer = await read();
    } catch {
      answer = false;
    }
    if (call !== calls) return;
    running = false;
    const worksAgain = failed > 0 && answer !== false;
    failed = answer === false ? failed + 1 : 0;
    if (worksAgain) for (const other of [...channel.watchers]) if (other !== watcher) other.reachable(false);
    if (again || failed > 0) readSoon();
  };
  const readSoon = () => {
    if (ended) return;
    if (running) {
      again = true;
      return;
    }
    next ??= setTimeout(() => {
      next = undefined;
      if (isHidden()) waitsToBeSeen = true;
      else void run();
    }, Math.max(0, startedAt + (failed > 0 ? pauseAfter(failed - 1, Math.min(apartMs, RETRY_MS)) : apartMs) - Date.now()));
  };
  const changed = () => {
    failed = Math.min(failed, 1);
    clearTimeout(next);
    next = undefined;
    readSoon();
  };
  const reachable = (cameBack: boolean) => {
    if (running && cameBack) void run();
    else if (failed > 0) changed();
  };
  const seen = () => {
    if (!waitsToBeSeen) return;
    waitsToBeSeen = false;
    readSoon();
  };
  const watcher: Watcher = { topics, changed, readSoon, reachable, seen };
  const removeWatcher = channel.add(watcher);
  void run();
  const stop = () => {
    ended = true;
    clearTimeout(next);
    removeWatcher();
  };
  return Object.assign(stop, { checkAgain: changed });
}
