import { fleetWrites } from './store';

const LONGEST_PAUSE_MS = 60 * 60_000;

/**
 * What a look found: `nothing` it has to look after, `something` it has to, or something that only the computer can
 * make better one day (`some-day`), for example a key store that is missing.
 */
export type Found = 'nothing' | 'something' | 'some-day';

/**
 * Looks after something of Fleet every `everyMs`. While the last look found nothing and no Fleet file was written
 * since, it does not look again: a FLUJO without linked machines reads none of these files. After `some-day` the
 * pauses become longer and longer. A look that failed is repeated the next time.
 */
export function lookRegularly(everyMs: number, look: () => Promise<Found>): ReturnType<typeof setInterval> {
  let writes: number | undefined;
  let restsUntil = 0;
  let pauseMs = everyMs;
  const timer = setInterval(() => {
    if (writes === fleetWrites() && Date.now() < restsUntil) return;
    writes = fleetWrites();
    void look().then((found) => {
      pauseMs = found === 'some-day' ? Math.min(LONGEST_PAUSE_MS, pauseMs * 2) : everyMs;
      restsUntil = found === 'nothing' ? Infinity : found === 'something' ? 0 : Date.now() + pauseMs;
    }, () => { restsUntil = 0; });
  }, everyMs);
  timer.unref?.();
  return timer;
}
