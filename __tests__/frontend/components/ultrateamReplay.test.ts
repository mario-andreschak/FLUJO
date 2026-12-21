/** The team graph's replay (#1870): one message after another, never skipping one, at any speed. */
import { ReplayEngine, REPLAY_HOLD_MS, curvePath, curvePoint, edgesOf, messagesOf, recipientOf, type MessageEvent } from '@/frontend/components/Ultrateam/replay';
import type { UltrateamEvent } from '@/shared/types/ultrateam';

const message = (id: string, from: string, to: string, audience: 'direct' | 'team' = 'direct', groupId?: string): MessageEvent => ({
  topic: 'message', type: 'message_sent', messageId: id, from, to, audience, text: id, at: '2026-12-20T10:00:00Z', ...(groupId ? { groupId } : {}),
} as MessageEvent);

describe('the replay', () => {
  it('holds each message, moves one per step even after a long pause, and finishes on the last', () => {
    const engine = new ReplayEngine(3);
    expect(engine.snapshot()).toMatchObject({ index: 0, progress: 0, finished: false, duration: 3 * REPLAY_HOLD_MS });
    expect(engine.advance(REPLAY_HOLD_MS / 2)).toMatchObject({ index: 0, progress: 0.5, changed: false });
    expect(engine.advance(60_000)).toMatchObject({ index: 1, changed: true });
    expect(engine.advance(60_000)).toMatchObject({ index: 2, changed: true });
    expect(engine.advance(60_000)).toMatchObject({ index: 2, finished: true, progress: 1 });
    expect(engine.advance(10)).toMatchObject({ index: 2, finished: true });
  });

  it('plays faster at a higher speed, seeks within bounds, and goes on with new messages', () => {
    const engine = new ReplayEngine(2);
    expect(engine.advance(REPLAY_HOLD_MS / 4, 4)).toMatchObject({ index: 1, changed: true });
    expect(engine.seek(99)).toMatchObject({ index: 1, progress: 0, changed: true });
    expect(engine.seek(-3)).toMatchObject({ index: 0 });
    engine.seek(1);
    engine.advance(REPLAY_HOLD_MS);
    expect(engine.snapshot().finished).toBe(true);
    expect(engine.grow(4)).toMatchObject({ index: 1, finished: false });
    expect(engine.advance(REPLAY_HOLD_MS)).toMatchObject({ index: 2 });
    expect(new ReplayEngine(0).seek(2)).toMatchObject({ index: 0, finished: true });
  });

  it('shows a message to everyone once and draws an edge to every other member', () => {
    const events: UltrateamEvent[] = [
      message('a', 'boss', 'ana'), message('b', 'boss', 'ana', 'team', 'g'), message('c', 'boss', 'bea', 'team', 'g'), message('d', 'ana', 'boss'),
      { topic: 'team', type: 'paused', at: 'x' } as UltrateamEvent,
    ];
    const messages = messagesOf(events);
    expect(messages.map((entry) => entry.messageId)).toEqual(['a', 'b', 'd']);
    expect(recipientOf(messages[1])).toBe('team');
    expect(edgesOf(messages, ['boss', 'ana', 'bea'])).toEqual([
      { id: 'boss->ana', from: 'boss', to: 'ana', count: 2, messages: [0, 1] },
      { id: 'boss->bea', from: 'boss', to: 'bea', count: 1, messages: [1] },
      { id: 'ana->boss', from: 'ana', to: 'boss', count: 1, messages: [2] },
    ]);
  });

  it('bends a→b and b→a to different sides, and the pulse starts and ends on the nodes', () => {
    expect(curvePoint(0, 0, 100, 0, 20, 0)).toEqual({ x: 0, y: 0 });
    expect(curvePoint(0, 0, 100, 0, 20, 1)).toEqual({ x: 100, y: 0 });
    expect(curvePoint(0, 0, 100, 0, 20, 0.5).y).toBeGreaterThan(0);
    expect(curvePoint(100, 0, 0, 0, 20, 0.5).y).toBeLessThan(0);
    expect(curvePath(0, 0, 100, 0, 20)).toBe('M 0 0 C 45 18, 55 18, 100 0');
  });
});
