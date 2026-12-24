import { pageWindowOf, type TurnDistance } from '@/frontend/chat/talk/pageWindow';
import { turnsOf } from '@/frontend/chat/talk/turns';
import type { MessagePage } from '@/shared/types/chatPage';
import { answers, asks } from './talkFixtures';

const page = (from: number, more: Partial<MessagePage> = {}): MessagePage => ({
  messages: [asks(`${from}`), answers(`${from + 1}`), asks(`${from + 2}`), answers(`${from + 3}`)], ...more,
});
const at = (top: number, bottom: number): TurnDistance => ({ nearest: Math.min(top, bottom), top, bottom });

function windowOf(pages: MessagePage[], distances: Record<string, TurnDistance>) {
  const { before, after, kept } = pageWindowOf(pages, turnsOf(pages, undefined, []), new Map(Object.entries(distances)));
  return { before, after, kept: kept.map(({ messages }) => messages[0].id) };
}

describe('pageWindowOf', () => {
  it('reads the next page before the person gets there, at either end', () => {
    const pages = [page(10, { before: '10', after: '13' })];
    expect(windowOf(pages, { 10: at(2, 0), 12: at(0, 5) })).toEqual({ before: ['10'], after: [], kept: ['10'] });
    expect(windowOf(pages, { 10: at(5, 0), 12: at(0, 1) })).toEqual({ before: [], after: ['13'], kept: ['10'] });
    expect(windowOf(pages, { 10: at(5, 0), 12: at(0, 5) })).toEqual({ before: [], after: [], kept: ['10'] });
  });

  it('reads nothing where the talk begins and ends', () => {
    expect(windowOf([page(1)], { 1: at(0, 0), 3: at(0, 0) })).toEqual({ before: [], after: [], kept: ['1'] });
  });

  it('fills a gap from the side the person is at', () => {
    const pages = [page(1, { after: '4' }), page(50, { before: '50' })];
    expect(windowOf(pages, { 1: at(0, 0), 3: at(0, 1), 50: at(4, 5), 52: at(5, 6) }).after).toEqual(['4']);
    expect(windowOf(pages, { 1: at(9, 8), 3: at(8, 7), 50: at(0, 0), 52: at(0, 1) }).before).toEqual(['50']);
  });

  it('lets go of pages far away, but never of the newest one or of one that was not drawn yet', () => {
    const pages = [page(1), page(5), page(9), page(13)];
    const near = at(0, 0);
    const far = at(20, 20);
    expect(windowOf(pages, { 1: near, 3: near, 5: near, 7: far, 9: far, 11: far, 13: far, 15: far }).kept).toEqual(['1', '5', '13']);
    expect(windowOf(pages, { 1: far, 3: far, 5: far, 7: far, 9: near, 11: near }).kept).toEqual(['9', '13']);
  });

  it('keeps every page of a turn that is in sight, however long it is', () => {
    const pages = [
      { messages: [asks('1'), answers('2')] }, { messages: [answers('3'), answers('4')] }, { messages: [answers('5')] },
    ];
    expect(windowOf(pages, { 1: { nearest: 0, top: 40, bottom: 0 } }).kept).toEqual(['1', '3', '5']);
  });
});
