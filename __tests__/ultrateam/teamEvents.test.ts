/** @jest-environment node */
import { board } from './fakeFactoryTeam';

jest.mock('flujo-factory/team', () => jest.requireActual('./fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/services/ultrateam/teamRunner', () => {
  const { FactoryTeam } = jest.requireActual('./fakeFactoryTeam');
  return { withUltrateamBoard: async (teamId: string, read: (team: unknown) => Promise<unknown>) => read(new FactoryTeam(`/data/${teamId}`)) };
});

import { decodeEventsCursor, encodeEventsCursor, pageUltrateamEvents, readEventsLimit } from '@/backend/services/ultrateam/teamEvents';
import { UltrateamActionError } from '@/backend/services/ultrateam/teamErrors';

const message = (n: number) => ({ topic: 'message', type: 'message_sent', messageId: `m${n}`, from: 'ana', to: 'boss', audience: 'direct', text: `hello ${n}`, at: `2026-12-20T10:00:0${n}Z` });

describe('a team\'s whole history, page by page (#1870)', () => {
  beforeEach(() => {
    board.reset();
    board.history.set(0, { events: [1, 2, 3, 4, 5].map(message), cursor: 'tf1:a', more: true });
    board.history.set('tf1:a', { events: [6, 7].map(message), cursor: 'tf1:b', more: false });
  });

  it('pages through every batch of the board in pages of any size, and then waits for what is new', async () => {
    const seen: string[] = [];
    let after: string | null = null;
    const pages: Array<{ count: number; more: boolean }> = [];
    for (let page = 0; page < 10; page += 1) {
      const answer = await pageUltrateamEvents('team-x', { after, limit: 2 });
      seen.push(...answer.events.map((event) => (event as { messageId: string }).messageId));
      pages.push({ count: answer.events.length, more: answer.more });
      after = answer.cursor;
      if (!answer.more) break;
    }
    expect(seen).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    expect(pages).toEqual([{ count: 2, more: true }, { count: 2, more: true }, { count: 1, more: true }, { count: 2, more: false }]);
    // Nothing new yet: an empty page with the same place to go on from.
    const quiet = await pageUltrateamEvents('team-x', { after, limit: 2 });
    expect(quiet).toEqual({ events: [], cursor: after, more: false });
    board.history.set('tf1:b', { events: [message(8)], cursor: 'tf1:c', more: false });
    expect((await pageUltrateamEvents('team-x', { after, limit: 2 })).events).toEqual([message(8)]);
  });

  it('gives a whole batch in one page when the limit allows it', async () => {
    const first = await pageUltrateamEvents('team-x', { limit: 1000 });
    expect(first.events).toHaveLength(5);
    expect(decodeEventsCursor(first.cursor)).toEqual({ b: 'tf1:a', k: 0 });
    expect(first.more).toBe(true);
  });

  it('names a cursor or limit it did not give', async () => {
    expect(() => decodeEventsCursor('tf1:a')).toThrow(UltrateamActionError);
    expect(() => decodeEventsCursor(`ue1:${Buffer.from('{"b":0,"k":-1}').toString('base64url')}`)).toThrow(/after is a cursor/);
    expect(decodeEventsCursor(encodeEventsCursor({ b: 'tf1:z', k: 3 }))).toEqual({ b: 'tf1:z', k: 3 });
    expect(readEventsLimit(null)).toBe(200);
    expect(readEventsLimit('50')).toBe(50);
    expect(() => readEventsLimit('0')).toThrow(/limit is a whole number from 1 to 1000/);
    expect(() => readEventsLimit('2.5')).toThrow(UltrateamActionError);
  });
});
