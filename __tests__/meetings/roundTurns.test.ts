import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { GONE_BEFORE_GOING_ON_MS, type ParticipantTurnOutcome } from '@/backend/execution/meeting/remoteAndModelParticipants';
import { takeTurns, withoutItsAi } from '@/backend/execution/meeting/roundTurns';
import type { MeetingMode, MeetingParticipant } from '@/shared/types/meeting';

const START = new Date('2026-12-24T10:00:00Z').getTime();
const SECOND = 1_000;

const seat = (id: string) => ({ id, name: id, conversationId: `chat-of-${id}` }) as MeetingParticipant;
const answerOf = (id: string, facts: Partial<ParticipantTurnOutcome> = {}): ParticipantTurnOutcome =>
  ({ participantId: id, turnId: `turn-${id}`, content: '', actions: [], ...facts });

function round(names: string[], { atOnce, mode = 'meeting' as MeetingMode }: { atOnce?: number; mode?: MeetingMode } = {}) {
  const begun: string[] = [];
  const answer = new Map<string, (outcome: ParticipantTurnOutcome) => void>();
  const outcomes = takeTurns(
    { mode, policy: { concurrencyLimit: atOnce } as never },
    { startedAt: START },
    names.map(seat),
    async ({ id }, goOnWithout) => {
      begun.push(id);
      const outcome = await new Promise<ParticipantTurnOutcome>(resolve => {
        answer.set(id, resolve);
        goOnWithout.addEventListener('abort', () => resolve(answerOf(id)));
      });
      return withoutItsAi(outcome, goOnWithout);
    },
  );
  let result: ParticipantTurnOutcome[] | undefined;
  void outcomes.then(all => { result = all; });
  return {
    begun,
    result: () => result,
    says: async (id: string, content = `${id} says yes`) => {
      answer.get(id)?.(answerOf(id, { content }));
      await jest.advanceTimersByTimeAsync(0);
    },
    aiIsAway: async (id: string, forMs: number) => {
      executionEventBus.emitterFor(`chat-of-${id}`)({
        type: 'recovery:retry', attempt: 2, waitingSince: Date.now(), retryAt: Date.now() + forMs,
        failure: { category: 'rate_limit', message: `The limit of ${id} is used up.`, retryable: true },
      });
      await jest.advanceTimersByTimeAsync(0);
    },
    after: (ms: number) => jest.advanceTimersByTimeAsync(ms),
  };
}

describe('the turns of a round', () => {
  beforeEach(() => jest.useFakeTimers({ now: START }));
  afterEach(() => jest.useRealTimers());

  it('goes on without somebody whose AI is away for longer than the others needed, and says why and until when', async () => {
    const meeting = round(['ana', 'ben']);
    await meeting.aiIsAway('ben', 4 * 3_600 * SECOND);
    await meeting.after(20 * SECOND);
    expect(meeting.result()).toBeUndefined();
    await meeting.says('ana');
    expect(meeting.result()).toEqual([
      answerOf('ana', { content: 'ana says yes' }),
      answerOf('ben', { error: 'The limit of ben is used up.', triesAgainAt: START + 4 * 3_600 * SECOND }),
    ]);
  });

  it('waits for the next try when it comes soon, and for as long as somebody who got through needs', async () => {
    const meeting = round(['ana', 'ben']);
    await meeting.after(20 * SECOND);
    await meeting.says('ana');
    await meeting.aiIsAway('ben', 5 * SECOND);
    await meeting.after(5 * SECOND);
    executionEventBus.emitterFor('chat-of-ben')({ type: 'model:delta', messageId: 'm', delta: 'I ' } as never);
    await meeting.after(3_600 * SECOND);
    expect(meeting.result()).toBeUndefined();
    await meeting.says('ben');
    expect(meeting.result()?.map(({ content }) => content)).toEqual(['ana says yes', 'ben says yes']);
  });

  it('gives an AI that fails again and again as long as the others needed', async () => {
    const meeting = round(['ana', 'ben']);
    await meeting.after(20 * SECOND);
    await meeting.says('ana');
    for (const pause of [5, 10]) {
      await meeting.aiIsAway('ben', pause * SECOND);
      await meeting.after(pause * SECOND);
      expect(meeting.result()).toBeUndefined();
    }
    await meeting.aiIsAway('ben', 20 * SECOND);
    expect(meeting.result()?.[1]).toMatchObject({ error: 'The limit of ben is used up.' });
  });

  it('lets all of them wait while nobody gets an answer', async () => {
    const meeting = round(['ana', 'ben']);
    for (const id of ['ana', 'ben']) await meeting.aiIsAway(id, 4 * 3_600 * SECOND);
    await meeting.after(4 * 3_600 * SECOND);
    expect(meeting.result()).toBeUndefined();
    await meeting.says('ana');
    await meeting.says('ben');
    expect(meeting.result()?.map(({ error }) => error)).toEqual([undefined, undefined]);
  });

  it('gives the place of somebody who waits to the next one', async () => {
    const meeting = round(['ana', 'ben', 'cleo'], { atOnce: 1 });
    expect(meeting.begun).toEqual(['ana']);
    await meeting.aiIsAway('ana', 3_600 * SECOND);
    expect(meeting.begun).toEqual(['ana', 'ben']);
    await meeting.says('ben');
    expect(meeting.begun).toEqual(['ana', 'ben', 'cleo']);
    await meeting.says('cleo');
    expect(meeting.result()?.map(({ content, error }) => content || error)).toEqual([
      'The limit of ana is used up.', 'ben says yes', 'cleo says yes',
    ]);
  });

  it('waits half an hour at most for somebody who has the round alone, because the others wait for it', async () => {
    const soon = round(['lead']);
    await soon.aiIsAway('lead', GONE_BEFORE_GOING_ON_MS - SECOND);
    expect(soon.result()).toBeUndefined();
    await soon.aiIsAway('lead', GONE_BEFORE_GOING_ON_MS + SECOND);
    expect(soon.result()).toEqual([answerOf('lead', { error: 'The limit of lead is used up.', triesAgainAt: Date.now() + GONE_BEFORE_GOING_ON_MS + SECOND })]);
  });

  it('waits for a second opinion until it comes', async () => {
    const opinion = round(['ana', 'ben'], { mode: 'consult' });
    await opinion.says('ana');
    await opinion.aiIsAway('ben', 24 * 3_600 * SECOND);
    expect(opinion.result()).toBeUndefined();
    await opinion.says('ben');
    expect(opinion.result()?.[1]).toMatchObject({ content: 'ben says yes' });
  });
});
