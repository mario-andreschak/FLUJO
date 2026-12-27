import { firstNewMessage, newMessagesAfter } from '@/frontend/chat/talk/talkMarks';
import { turnsOf } from '@/frontend/chat/talk/turns';
import type { ChatRun, MessagePage } from '@/shared/types/chatPage';
import { answers, asks, calls, pagesOf, results } from './talkFixtures';

const talk = [asks('1'), answers('2'), asks('3'), answers('4', 'I look.'), calls('5', 'a'), results('6', 'a'), answers('7')];
const turnsIn = (pages: MessagePage[], run?: ChatRun) => turnsOf(pages, run, []);

const seen = (messageId: string) => ({ messageId, at: Number(messageId) * 1000 });

describe('the first new message', () => {
  it('is the next one the person can see, not one inside the folded work', () => {
    expect(firstNewMessage(turnsIn(pagesOf(talk)), seen('2'))).toBe('3');
    expect(firstNewMessage(turnsIn(pagesOf(talk)), seen('4'))).toBe('7');
  });

  it('is none when everything was seen, and unknown while messages are missing where it may stand', () => {
    expect(firstNewMessage(turnsIn(pagesOf(talk)), seen('7'))).toBeNull();
    expect(firstNewMessage(turnsIn([{ messages: talk.slice(3), before: '4' }]), seen('2'))).toBeUndefined();
    expect(firstNewMessage(turnsIn([{ messages: talk.slice(0, 2), after: '2' }]), seen('2'))).toBeUndefined();
    expect(firstNewMessage(turnsIn([{ messages: talk.slice(0, 1), after: '1' }, { messages: talk.slice(2), before: '3' }]), seen('1')))
      .toBeUndefined();
  });

  it('is known by the time when the last seen one is in work that is not loaded', () => {
    const begin = { id: '3', at: 3000, steps: 1, files: [] };
    expect(firstNewMessage(turnsIn([{ messages: talk.slice(5), before: '6', begin }]), seen('4'))).toBe('7');
    expect(firstNewMessage(turnsIn([{ messages: talk.slice(5), before: '6', begin }]), seen('2'))).toBeUndefined();
  });
});

describe('the number of new messages below', () => {
  it('counts what others wrote and can be seen', () => {
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '1', undefined)).toBe(2);
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '2', undefined)).toBe(1);
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '7', undefined)).toBe(0);
  });

  it('leaves out what stood there before the person came', () => {
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '1', undefined, talk[1].timestamp)).toBe(1);
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '1', undefined, talk.at(-1)!.timestamp)).toBe(0);
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '1', answers('8', 'And'), answers('8').timestamp)).toBe(0);
    expect(newMessagesAfter(turnsIn(pagesOf(talk)), '1', answers('9', 'And'), answers('8').timestamp)).toBe(1);
  });

  it('counts every text while the agent works, and the one being written once it says something', () => {
    const turns = turnsIn(pagesOf(talk.slice(0, 6)), { id: 'r', startedAt: 3000, steps: [] });
    expect(newMessagesAfter(turns, '3', undefined)).toBe(1);
    expect(newMessagesAfter(turns, '3', answers('8', ''))).toBe(1);
    expect(newMessagesAfter(turns, '3', answers('8', 'And'))).toBe(2);
    expect(newMessagesAfter(turns, '8', answers('8', 'And'))).toBe(0);
  });

  it('is unknown when messages in between or at the end are not loaded', () => {
    expect(newMessagesAfter(turnsIn([{ messages: talk.slice(0, 2), after: '2' }, { messages: talk.slice(6), before: '7' }]), '1', undefined))
      .toBeUndefined();
    expect(newMessagesAfter(turnsIn([{ messages: talk.slice(0, 2), after: '2' }]), '1', undefined)).toBeUndefined();
  });
});
