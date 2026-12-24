import {
  approvalLevelNow, approvalLevelOf, levelForBatch, levelForRun, requestedLevel, savedLevel,
} from '@/backend/execution/flow/approvalSetting';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { APPROVAL_LEVELS } from '@/shared/types/approval';

afterEach(() => getConversationStates().clear());

it('reads what chats saved before there were three levels', () => {
  expect(approvalLevelOf({ requireApproval: true })).toBe('ask');
  expect(approvalLevelOf({ requireApproval: false })).toBe('never');
  expect(approvalLevelOf({})).toBe('never');
});

it.each(APPROVAL_LEVELS)('keeps "%s" so that an outside program still reads yes or no', (level) => {
  const saved = savedLevel(level, { chosen: { place: 'here' } as never });
  expect(saved.requireApproval).toBe(level !== 'never');
  expect(saved.chosen).toMatchObject({ place: 'here' });
  expect(approvalLevelOf(saved)).toBe(level);
});

it('takes a yes of an outside program for the strictest level, unless the person chose the middle one', () => {
  expect(requestedLevel(true)).toBe('ask');
  expect(requestedLevel(true, 'matters')).toBe('matters');
  expect(requestedLevel(true, 'never')).toBe('ask');
  expect(requestedLevel(false, 'ask')).toBe('never');
});

describe('the level a run starts with', () => {
  it('is the one of the chat when the request says nothing', () => {
    for (const saved of APPROVAL_LEVELS) for (const outside of [true, false]) expect(levelForRun(undefined, saved, outside)).toBe(saved);
  });

  it('can be made stricter by an outside program, never freer', () => {
    expect(levelForRun(false, 'ask', true)).toBe('ask');
    expect(levelForRun('never', 'matters', true)).toBe('matters');
    expect(levelForRun('matters', 'ask', true)).toBe('ask');
    expect(levelForRun(true, 'never', true)).toBe('ask');
    expect(levelForRun('matters', 'never', true)).toBe('matters');
  });

  it('is what the person at this computer says', () => {
    expect(levelForRun(false, 'ask', false)).toBe('never');
    expect(levelForRun('matters', 'ask', false)).toBe('matters');
  });
});

it('gives a helper the level of the chat the person looks at, whatever the helper brings along', () => {
  const chat = { conversationId: 'chat', ...savedLevel('matters', {}) } as SharedState;
  const helper = { conversationId: 'helper', approvalConversationId: 'chat', requireApproval: false } as SharedState;
  getConversationStates().set('chat', chat).set('helper', helper);
  expect(levelForBatch(helper)).toBe('matters');
  Object.assign(chat, savedLevel('ask', chat));
  expect(levelForBatch(helper)).toBe('ask');
  expect(approvalLevelNow('gone', 'matters')).toBe('matters');
});
