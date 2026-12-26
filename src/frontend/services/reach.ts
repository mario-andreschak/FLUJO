import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/services/reach');

const ANSWERS_WITHIN_MS = 2_000;
const ASKS_AGAIN_AFTER_MS = 3_000;

let isReached = true;
let wasClosed = false;
const watchers = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let question = 0;

function say(next: boolean): void {
  if (next === isReached) return;
  isReached = next;
  for (const watcher of watchers) watcher();
}

async function answers(): Promise<boolean> {
  try {
    const answer = await fetch('/icons/message-96.png', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) });
    return answer.ok;
  } catch (error) {
    log.debug('FLUJO did not answer', { error });
    return false;
  }
}

/** Whether FLUJO can be reached from this window at all. The connection of the window tells what it hears. */
export const reach = {
  is: (): boolean => isReached,
  /** FLUJO said that it goes on only for the computer it runs on. */
  wasClosed: (): boolean => wasClosed,
  close(isClosed: boolean): void {
    wasClosed = isClosed;
  },
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  rest(): void {
    question += 1;
    clearTimeout(timer);
  },
  heard(): void {
    reach.rest();
    say(true);
  },
  /** Asks when nothing is heard for `withinMs`. */
  expectWord(withinMs: number, onAnswer: (cameBack: boolean) => void): void {
    reach.rest();
    timer = setTimeout(() => void reach.ask(onAnswer), withinMs);
  },
  /** Asks FLUJO, again and again until it answers or something is heard. */
  async ask(onAnswer: (cameBack: boolean) => void): Promise<void> {
    reach.rest();
    const own = question;
    const isAnswered = await answers();
    if (own !== question) return;
    const cameBack = isAnswered && !isReached;
    say(isAnswered);
    if (isAnswered) onAnswer(cameBack);
    else timer = setTimeout(() => void reach.ask(onAnswer), ASKS_AGAIN_AFTER_MS);
  },
};
