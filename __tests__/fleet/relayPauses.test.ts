jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => `${jest.requireActual<typeof import('node:os')>('node:os').tmpdir()}/flujo-relay-pauses-test`,
}));

import type { FleetLinkRecord } from '@/shared/types/fleet';
import { forgetRelayPauses, NOT_LINKED_PAUSE, pauseRelay, RELAY_PAUSE, relayPaused, startRelayCall } from '@/backend/services/fleet/relayPauses';

/**
 * Issue #1947: a relay that could not pass a call on is left out of status reads for a while, and every pause ends by
 * itself, doubling up to a cap, never inside the call that set it, and as soon as the relay is linked again or
 * restarts.
 */

type Relay = Pick<FleetLinkRecord, 'machineId' | 'pairedAt' | 'card'>;
const MINUTE = 60_000;
let serial = 0;

function relay(): Relay {
  serial += 1;
  return { machineId: `m_relay${serial}`, pairedAt: '2026-12-21T10:00:00.000Z', card: { issuedAt: '2026-12-21T10:00:00.000Z' } as FleetLinkRecord['card'] };
}

/** The minutes each pause in a row lasts, read by asking just before and just after it ends. */
function pauseLengths(relayLink: Relay, target: string, notLinked: boolean, rows: number): number[] {
  const lengths: number[] = [];
  let now = 1_000_000;
  for (let row = 0; row < rows; row += 1) {
    pauseRelay(relayLink, target, notLinked, now);
    const call = startRelayCall();
    let minutes = 0;
    while (relayPaused(relayLink, target, call, now + (minutes + 1) * MINUTE - 1)) minutes += 1;
    lengths.push(minutes);
    now += minutes * MINUTE;
    expect(relayPaused(relayLink, target, call, now)).toBe(false);
  }
  return lengths;
}

describe('relay pauses', () => {
  it('last 1 minute, doubling to 10, for a relay that could not pass a call on', () => {
    expect(pauseLengths(relay(), 'm_target', false, 7)).toEqual([1, 2, 4, 8, 10, 10, 10]);
    expect(RELAY_PAUSE.longestMs).toBe(10 * MINUTE);
  });

  it('last 10 minutes, doubling to 30, for a relay that has no link with the machine', () => {
    expect(pauseLengths(relay(), 'm_target', true, 4)).toEqual([10, 20, 30, 30]);
    expect(NOT_LINKED_PAUSE.longestMs).toBe(30 * MINUTE);
  });

  it('do not count for a call that started before the pause was set', () => {
    const r = relay();
    const running = startRelayCall();
    pauseRelay(r, 'm_target', false);
    expect(relayPaused(r, 'm_target', running)).toBe(false);
    expect(relayPaused(r, 'm_target', startRelayCall())).toBe(true);
  });

  it('end when the relay is linked again or sends a newer card', () => {
    const r = relay();
    pauseRelay(r, 'm_target', true);
    expect(relayPaused(r, 'm_target', startRelayCall())).toBe(true);
    expect(relayPaused({ ...r, pairedAt: '2026-12-21T11:00:00.000Z' }, 'm_target', startRelayCall())).toBe(false);
    expect(relayPaused({ ...r, card: { ...r.card, issuedAt: '2026-12-21T11:00:00.000Z' } }, 'm_target', startRelayCall())).toBe(false);
  });

  it('end for a machine as soon as it is reached, and only for that machine', () => {
    const r = relay();
    pauseRelay(r, 'm_one', false);
    pauseRelay(r, 'm_two', false);
    forgetRelayPauses('m_one');
    const call = startRelayCall();
    expect(relayPaused(r, 'm_one', call)).toBe(false);
    expect(relayPaused(r, 'm_two', call)).toBe(true);
  });
});
