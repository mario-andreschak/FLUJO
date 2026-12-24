/** @jest-environment ./jest.environment.jsdom.cjs */
import { hitsIn, placesOf, rangesOf } from '@/frontend/chat/talk/places/findWords';
import { answers, asks, pagesOf, results } from './talkFixtures';

describe('finding words', () => {
  it('does not mind capitals and accents, and keeps the places right', () => {
    const text = 'Das Café im CAFE, ein İ und cafe\u0301';
    expect(placesOf('café', text).map(([from, to]) => text.slice(from, to))).toEqual(['Café', 'CAFE', 'cafe']);
  });

  it('tells syllables apart that begin with the same sign', () => {
    expect(placesOf('한국', '학교에서 한국 책')).toEqual([[5, 7]]);
  });

  it('looks for each word by itself, like the search of the server, and for words between quotation marks as they stand', () => {
    const text = 'The key lies there, then the keys';
    const found = (words: string) => placesOf(words, text).map(([from, to]) => text.slice(from, to));
    expect(found('then key the')).toEqual(['The', 'key', 'the', 'then', 'the', 'key']);
    expect(found('"key lies"')).toEqual(['key lies']);
    const pages = pagesOf([asks('1', 'Where is the key?'), answers('2', 'It lies under the key board')], 2);
    expect(hitsIn(pages, 'key lies').map(({ messageId }) => messageId)).toEqual(['2']);
  });

  it('finds nothing for nothing', () => {
    expect(placesOf('  ', 'abc')).toEqual([]);
  });

  it('marks a word that is made of several pieces', () => {
    document.body.innerHTML = '<p>One wo<b>r</b>d and a <i>word</i></p>';
    const marked = rangesOf('word', document.body).map(({ startContainer, startOffset, endContainer, endOffset }) => {
      const range = document.createRange();
      range.setStart(startContainer, startOffset);
      range.setEnd(endContainer, endOffset);
      return range.toString();
    });
    expect(marked).toEqual(['word', 'word']);
  });

  it('gives the newest place first with some text around it, and the messages of the person without words', () => {
    const pages = pagesOf([
      asks('1', 'Where is the key?'), answers('2', `${'a '.repeat(80)}the key lies here`), results('3', 'x', 'key'), asks('4', 'Thanks'),
    ], 2);
    expect(hitsIn(pages, 'KEY').map(({ messageId, text }) => [messageId, text])).toEqual([
      ['2', expect.stringMatching(/^…a a.*the key lies here$/)], ['1', 'Where is the key?'],
    ]);
    expect(hitsIn(pages, '').map(({ messageId }) => messageId)).toEqual(['4', '1']);
  });
});
