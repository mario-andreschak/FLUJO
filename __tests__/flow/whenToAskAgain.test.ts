/** @jest-environment node */
import { goesOnAfterError, nextTryOf, runTakesOverWait } from '@/backend/execution/flow/whenToAskAgain';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';

const MINUTE = 60_000;
const NOW = Date.parse('2026-01-01T10:00:00Z');
const refusedWith = (errorDetails: Record<string, unknown>, more: Partial<SharedState> = {}): SharedState => ({
  conversationId: 'asks', messages: [], lastResponse: { success: false, error: 'Model execution failed', errorDetails: { modelId: 'ai', ...errorDetails } }, ...more,
}) as unknown as SharedState;
const inMinutes = (state: SharedState) => {
  const next = nextTryOf(state);
  return next && [Math.round((next.at - NOW) / MINUTE), next.isLong ? 'lets go' : 'stays'];
};

beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { jest.restoreAllMocks(); getConversationStates().clear(); });

it.each([
  ['a plan that is empty until a time', { status: 429, message: 'You have reached your usage limit. Try again in 3 hours.' }, [180, 'lets go']],
  ['a plan of an AI program that names its time in words only', { message: "You've hit your session limit, resets 2026-01-02 at 00:00 UTC" }, [840, 'lets go']],
  ['a plan that says nothing about its time', { status: 429, message: 'You have reached your usage limit.' }, [0, 'lets go']],
  ['a rate limit that ends soon', { status: 429, message: 'Too many requests', retryAfter: '120' }, [2, 'stays']],
  ['a rate limit that ends late', { status: 429, message: 'Too many requests', retryAfter: '3600' }, [60, 'lets go']],
  ['an overloaded AI', { status: 529, message: 'Overloaded' }, [0, 'stays']],
  ['a computer without network', { message: 'fetch failed: ENOTFOUND' }, [0, 'stays']],
])('asks again after %s', (_what, error, expected) => {
  expect(inMinutes(refusedWith(error))).toEqual(expected);
});

it.each([
  ['somebody has to pay', { status: 429, code: 'insufficient_quota', message: 'You exceeded your current quota.' }],
  ['the key is wrong', { status: 401, message: 'invalid api key' }],
  ['the talk is too long for the AI', { status: 400, message: 'context_length_exceeded: maximum context length' }],
  ['no AI had a part in it', { modelId: undefined, message: 'fetch failed' }],
])('does not ask again when %s', (_what, error) => {
  expect(nextTryOf(refusedWith(error))).toBeUndefined();
  expect(goesOnAfterError(refusedWith(error))).toBe(false);
});

it('waits longer and longer for a plan that names no time, at most five minutes', () => {
  const pauses = [0, 1, 2, 3, 9, 200].map((tries) => {
    const { at } = nextTryOf(refusedWith({ status: 429, message: 'You have reached your usage limit.' }, { unanswered: { tries, since: NOW } }))!;
    return (at - NOW) / 1_000;
  });
  expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
  expect(pauses[0]).toBeGreaterThanOrEqual(4);
  expect(pauses.slice(-2)).toEqual([300, 300]);
});

it('does not ask again while a call of this step has no result, because the AI could do it twice', () => {
  const messages = [{ id: '1', timestamp: NOW, role: 'assistant', content: '', tool_calls: [{ id: 'call', type: 'function', function: { name: 'send_it', arguments: '{}' } }] }];
  const busy = { status: 529, message: 'Overloaded' };
  expect(nextTryOf(refusedWith(busy, { messages } as Partial<SharedState>))).toBeUndefined();
  const answered = [...messages, { id: '2', timestamp: NOW, role: 'tool', tool_call_id: 'call', content: 'sent' }];
  expect(nextTryOf(refusedWith(busy, { messages: answered } as Partial<SharedState>))).toBeDefined();
});

it.each<[string, Partial<SharedState>]>([
  ['another program', { modelCaller: 'outside-app' }],
  ['a meeting', { meetingParticipant: {} } as Partial<SharedState>],
  ['the debugger', { debugMode: true }],
])('leaves the wait to %s, also when that one leads the chat that asked for the helper', (_who, leads) => {
  const busy = { status: 529, message: 'Overloaded' };
  expect(nextTryOf(refusedWith(busy, leads))).toBeUndefined();
  getConversationStates().set('leader', refusedWith(busy, { conversationId: 'leader', ...leads }));
  expect(nextTryOf(refusedWith(busy, { parentRunId: 'leader' }))).toBeUndefined();
});

it('takes a wait over from the call of the AI when it is long or another AI was chosen', () => {
  const plan = { delayMs: 10 * MINUTE, retryAt: NOW + 10 * MINUTE, reason: 'session_limit' as const, status: 429 };
  const short = { ...plan, delayMs: MINUTE, status: 529 };
  const state = refusedWith({});
  getConversationStates().set('asks', state);
  const ai = { provider: 'openai' as const };
  expect([runTakesOverWait('asks', ai, plan), runTakesOverWait('asks', ai, short), runTakesOverWait('unknown', ai, plan)]).toEqual([true, false, false]);
  state.nextSetup = { fields: { flowId: 'other' } };
  expect(runTakesOverWait('asks', ai, short)).toBe(true);
});

it('leaves a linked machine that is away to the meeting it takes part in, which shows that and asks it again', () => {
  const plan = { delayMs: MINUTE, retryAt: NOW + MINUTE, reason: 'provider_interruption' as const, status: 502 };
  getConversationStates().set('seat', refusedWith({}, { meetingParticipant: {} } as Partial<SharedState>));
  getConversationStates().set('chat', refusedWith({}));
  const waits = (chat: string, provider: 'fleet' | 'openai') => runTakesOverWait(chat, { provider }, plan);
  expect([waits('seat', 'fleet'), waits('seat', 'openai'), waits('chat', 'fleet')]).toEqual([true, false, false]);
});
