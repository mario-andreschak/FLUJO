import {
  approvalLevelNow, approvalLevelOf, levelForBatch, levelForRun, requestedLevel, savedLevel,
} from '@/backend/execution/flow/approvalSetting';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { runForCallerOf } from '@/backend/services/accounts/outsideCaller';
import { actingAsPerson, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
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
  expect(requestedLevel(true, 'looks')).toBe('looks');
  expect(requestedLevel(true, 'never')).toBe('ask');
  expect(requestedLevel(false, 'ask')).toBe('never');
});

describe('the level a run starts with', () => {
  const machine = `m_${'a'.repeat(26)}`;
  const fromOutside = <T,>(work: () => T) => runForCallerOf(new Request('http://flujo.example/v1/chat/completions'), false, work);
  const fromMachine = (mark: string) => <T,>(work: () => T) => runForLinkedMachine(mark, () => runForCallerOf(new Request('http://localhost/'), true, work));

  it('is the one of the chat when the request says nothing', () => {
    for (const saved of APPROVAL_LEVELS) {
      expect(levelForRun(undefined, saved)).toBe(saved);
      expect(fromOutside(() => levelForRun(undefined, saved))).toBe(saved);
    }
  });

  it('can be made stricter by an outside program, never freer', () => {
    const level = (...args: Parameters<typeof levelForRun>) => fromOutside(() => levelForRun(...args));
    expect(level(false, 'ask')).toBe('ask');
    expect(level('never', 'matters')).toBe('matters');
    expect(level('matters', 'ask')).toBe('ask');
    expect(level(true, 'never')).toBe('ask');
    expect(level('matters', 'never')).toBe('matters');
  });

  it('is what the person at this computer says', () => {
    expect(levelForRun(false, 'ask')).toBe('never');
    expect(levelForRun('matters', 'ask')).toBe('matters');
  });

  it.each([['acts as the person', actingAsPerson(machine)], ['may only do some things', machine]])('is what the chat of a linked machine says that %s', (_link, mark) => {
    expect(fromMachine(mark)(() => levelForRun('never', 'ask'))).toBe('never');
    expect(fromMachine(mark)(() => levelForRun('matters', 'ask'))).toBe('matters');
    expect(fromMachine(mark)(() => levelForRun(true, 'never'))).toBe('ask');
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
