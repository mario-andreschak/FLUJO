import type { FleetLinkRecord } from '@/shared/types/fleet';
import { installState } from './store';

/**
 * Relays left out of status reads for a machine for a while, so a machine that is away does not cost every relay a
 * call on every read of the Fleet page. Only status reads (`background` calls) skip a paused relay; a call a person
 * makes tries it too, after the others, so a machine that came back through a relay is reached at once.
 *
 * A relay that could not pass a call on is left out for 1 minute, doubling to 10. A relay that has no link with the
 * machine at all is left out for 10 minutes, doubling to 30. A pause:
 * - counts only for calls that started after it was set, so the retries of one read never skip a relay because the
 *   first try of that same read failed there;
 * - ends by itself, and all of a machine's pauses end as soon as any route reaches it;
 * - ends when the relay is linked again or sends a newer card (it restarted or changed), because what it said may
 *   no longer hold.
 */
export const RELAY_PAUSE = { firstMs: 60_000, longestMs: 10 * 60_000 };
export const NOT_LINKED_PAUSE = { firstMs: 10 * 60_000, longestMs: 30 * 60_000 };

interface Pause {
  /** In the time of `performance.now()`. */
  until: number;
  ms: number;
  /** Calls with a number above this one started after the pause was set. */
  afterCall: number;
  /** The relay's link and card when it was paused. */
  relay: string;
}

interface PauseState {
  pauses: Map<string, Pause>;
  calls: number;
}

const shared = (): PauseState => installState<PauseState>('relayPauses', () => ({ pauses: new Map(), calls: 0 }));
const keyOf = (relayId: string, target: string): string => `${relayId} ${target}`;
const stampOf = (relay: Pick<FleetLinkRecord, 'pairedAt' | 'card'>): string => `${relay.pairedAt} ${relay.card.issuedAt}`;

/** Numbers a call that may go through relays; pass the number to `relayPaused`. */
export function startRelayCall(): number {
  shared().calls += 1;
  return shared().calls;
}

/** `relay` could not pass a call on to `target`: it is left out of later status reads for that machine for a while. */
export function pauseRelay(relay: Pick<FleetLinkRecord, 'machineId' | 'pairedAt' | 'card'>, target: string, notLinked: boolean, now = performance.now()): void {
  const state = shared();
  const schedule = notLinked ? NOT_LINKED_PAUSE : RELAY_PAUSE;
  const key = keyOf(relay.machineId, target);
  const stamp = stampOf(relay);
  const existing = state.pauses.get(key);
  const previous = existing?.relay === stamp ? existing : undefined;
  const ms = previous ? Math.min(schedule.longestMs, Math.max(schedule.firstMs, previous.ms * 2)) : schedule.firstMs;
  state.pauses.set(key, { until: now + ms, ms, afterCall: state.calls, relay: stamp });
}

/** Whether call number `call` finds `relay` paused for `target`. */
export function relayPaused(relay: Pick<FleetLinkRecord, 'machineId' | 'pairedAt' | 'card'>, target: string, call: number, now = performance.now()): boolean {
  const pause = shared().pauses.get(keyOf(relay.machineId, target));
  return Boolean(pause && pause.until > now && call > pause.afterCall && pause.relay === stampOf(relay));
}

/** `target` was reached: no relay is left out for it any more. */
export function forgetRelayPauses(target: string): void {
  const pauses = shared().pauses;
  for (const key of pauses.keys()) if (key.endsWith(` ${target}`)) pauses.delete(key);
}
