import { farMessages } from '@/frontend/chat/talk/pageWindow';
import { turnsOf } from '@/frontend/chat/talk/turns';
import type { MessagePage } from '@/shared/types/chatPage';
import { answers, asks, calls, pagesOf, results } from './talkFixtures';

function farFrom(pages: MessagePage[], near: string[], drawn: string[]) {
  return [...farMessages(pages, turnsOf(pages, undefined, []), { near: new Set(near), drawn: new Set([...near, ...drawn]) })];
}

describe('farMessages', () => {
  const talk = pagesOf(Array.from({ length: 8 }, (_, at) => at % 2 ? answers(`${at}`) : asks(`${at}`)), 2);
  const all = ['0', '1', '2', '3', '4', '5', '6', '7'];

  it('are the ones of pages with nothing near, but never the newest ones', () => {
    expect(farFrom(talk, ['1', '2'], all)).toEqual(['4', '5']);
    expect(farFrom(talk, ['4'], all)).toEqual(['0', '1', '2', '3']);
    expect(farFrom(talk, all, all)).toEqual([]);
  });

  it('are the newest ones too when they are not the end of the talk', () => {
    expect(farFrom([...talk.slice(0, 3), { ...talk[3], after: '7' }], ['0'], all)).toEqual(['2', '3', '4', '5', '6', '7']);
  });

  it('are the ones inside long folded work, except directly beside what is near', () => {
    const work = pagesOf([
      asks('1'), calls('2', 'a'), results('3', 'a'), calls('4', 'b'), results('5', 'b'), calls('6', 'c'),
      results('7', 'c'), calls('8', 'd'), results('9', 'd'), answers('10'),
    ], 2);
    expect(farFrom(work, ['1', '10'], [])).toEqual(['5', '6']);
    expect(farFrom([{ ...work[1], before: '3' }, ...work.slice(2)], ['10'], [])).toEqual([]);
  });
});
