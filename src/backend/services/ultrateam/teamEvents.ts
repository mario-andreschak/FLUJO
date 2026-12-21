import type { TeamBatch } from 'flujo-factory/team';
import type { UltrateamEvent, UltrateamEventsPage } from '@/shared/types/ultrateam';
import { withUltrateamBoard } from './teamRunner';
import { UltrateamActionError } from './teamErrors';

/**
 * A team's whole board history, page by page (#1870): GET
 * /api/ultrateam/[teamId]/events?after=<cursor>&limit=<n>. The graph replays it
 * and the Messages tab threads it. The cursor is this endpoint's own: the board's
 * cursor plus how many events of the board's next batch were already given, so
 * a page can be any size while the board hands out batches of up to 1,000.
 */

export const DEFAULT_EVENTS_PAGE = 200;
export const MAX_EVENTS_PAGE = 1000;
/** A board with nothing new after the cursor says so only by staying quiet; this long is enough to know. */
const QUIET_MS = 200;
const PREFIX = 'ue1:';

interface Cursor { b: string | 0; k: number }

export function encodeEventsCursor(cursor: Cursor): string {
  return `${PREFIX}${Buffer.from(JSON.stringify(cursor)).toString('base64url')}`;
}

export function decodeEventsCursor(value: string | null | undefined): Cursor {
  if (!value) return { b: 0, k: 0 };
  const fail = () => new UltrateamActionError('after is a cursor an earlier page gave; leave it out to start at the beginning.');
  if (!value.startsWith(PREFIX)) throw fail();
  try {
    const parsed = JSON.parse(Buffer.from(value.slice(PREFIX.length), 'base64url').toString('utf8')) as Partial<Cursor>;
    const board = parsed.b === 0 || (typeof parsed.b === 'string' && parsed.b.length <= 4096) ? parsed.b : undefined;
    if (board === undefined || !Number.isInteger(parsed.k) || (parsed.k as number) < 0) throw fail();
    return { b: board, k: parsed.k as number };
  } catch (error) {
    if (error instanceof UltrateamActionError) throw error;
    throw fail();
  }
}

export function readEventsLimit(value: string | null | undefined): number {
  if (value === null || value === undefined || value === '') return DEFAULT_EVENTS_PAGE;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENTS_PAGE) throw new UltrateamActionError(`limit is a whole number from 1 to ${MAX_EVENTS_PAGE}.`);
  return limit;
}

/** The board's next batch after a cursor, or none when nothing happened since. */
async function nextBatch(read: (options: { after: string | 0; signal: AbortSignal }) => AsyncGenerator<TeamBatch>, after: string | 0): Promise<TeamBatch | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUIET_MS);
  const history = read({ after, signal: controller.signal });
  try {
    const first = await history.next();
    return first.done ? null : first.value;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await history.return(undefined);
  }
}

export async function pageUltrateamEvents(teamId: string, options: { after?: string | null; limit?: number } = {}): Promise<UltrateamEventsPage> {
  const cursor = decodeEventsCursor(options.after);
  const limit = options.limit ?? DEFAULT_EVENTS_PAGE;
  const batch = await withUltrateamBoard(teamId, (team) => nextBatch((input) => team.changes(input), cursor.b));
  if (!batch || cursor.k >= batch.events.length) {
    // Nothing new yet, or every event of this batch was given already.
    const next = batch && cursor.k >= batch.events.length ? { b: batch.cursor, k: 0 } : cursor;
    return { events: [], cursor: encodeEventsCursor(next), more: Boolean(batch?.more) };
  }
  const events = batch.events.slice(cursor.k, cursor.k + limit) as UltrateamEvent[];
  const used = cursor.k + events.length;
  if (used < batch.events.length) return { events, cursor: encodeEventsCursor({ b: cursor.b, k: used }), more: true };
  return { events, cursor: encodeEventsCursor({ b: batch.cursor, k: 0 }), more: Boolean(batch.more) };
}
