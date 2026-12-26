import { v4 as uuidv4 } from 'uuid';

type WhileHeld = () => (() => void) | void;

/** A window that is there answers within this. One that was only slow gives way when it hears that another one took over. */
const ANSWERS_WITHIN_MS = 300;
const LOOKS_AGAIN_AFTER_MS = 5_000;

interface Word {
  says: 'asks' | 'holds' | 'gone';
  id: string;
  since: number;
}

/**
 * The same as a lock of the browser for windows that have none, because the address is not encrypted: they agree among
 * themselves. A window that waits asks now and then whether the one that holds it still answers, so another one takes
 * over when that one closed, sleeps or broke. When two hold it, because one of them slept, the later one keeps it.
 */
function agreeOnLock(name: string, whileHeld: WhileHeld): () => void {
  if (typeof BroadcastChannel !== 'function') return whileHeld() ?? (() => undefined);
  const channel = new BroadcastChannel(`flujo-lock:${name}`);
  const id = uuidv4();
  let since = Date.now();
  let held: { end: ReturnType<WhileHeld> } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = (says: Word['says']) => channel.postMessage({ says, id, since } satisfies Word);
  const next = (act: () => void, inMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(act, inMs);
  };
  const take = () => {
    since = Date.now();
    held = { end: undefined };
    say('holds');
    held.end = whileHeld();
  };
  const ask = () => {
    say('asks');
    next(take, ANSWERS_WITHIN_MS);
  };
  const lookLater = () => next(ask, LOOKS_AGAIN_AFTER_MS);
  const letGo = () => {
    const { end } = held ?? {};
    held = undefined;
    end?.();
  };
  const isBeforeUs = (other: Word) => other.since < since || (other.since === since && other.id < id);
  channel.onmessage = ({ data }: MessageEvent<Word>) => {
    if (held) {
      if (data.says === 'holds' && !isBeforeUs(data)) {
        letGo();
        lookLater();
      } else if (data.says !== 'gone') say('holds');
    } else if (data.says === 'gone') ask();
    else if (data.says === 'holds' || isBeforeUs(data)) lookLater();
  };
  const leave = () => {
    if (!held) return;
    letGo();
    say('gone');
    lookLater();
  };
  const isBack = () => { if (held && document.visibilityState === 'visible') say('holds'); };
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', isBack);
  ask();
  return () => {
    leave();
    clearTimeout(timer);
    channel.close();
    window.removeEventListener('pagehide', leave);
    document.removeEventListener('visibilitychange', isBack);
  };
}

/**
 * Waits for a lock that the windows of this browser share and holds it until the returned function is called. It is
 * free again by itself when the window goes away.
 */
export function holdLock(name: string, mode: LockMode, whileHeld: WhileHeld): () => void {
  if (!navigator.locks) return agreeOnLock(name, whileHeld);
  const over = new AbortController();
  void navigator.locks.request(name, { mode, signal: over.signal }, () => {
    const end = whileHeld();
    return new Promise<void>((resolve) => {
      over.signal.addEventListener('abort', () => {
        end?.();
        resolve();
      });
    });
  }).catch(() => undefined);
  return () => over.abort();
}
