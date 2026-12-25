import { isHigherThan, markedParts, searchAt, writeFound, writeInto } from '@/frontend/chat/box/writing';
import { freeName } from '@/frontend/chat/store/mentions';

const at = (withCursor: string) => {
  const [before, after] = withCursor.split('|');
  return { text: before + after, cursor: before.length };
};
const search = (withCursor: string, mentions = {}) => {
  const { text, cursor } = at(withCursor);
  return searchAt(text, cursor, mentions);
};

describe('what somebody looks for while typing', () => {
  it('is a command only at the very start', () => {
    expect(search('/go|')).toEqual({ sign: '/', start: 0, query: 'go' });
    expect(search('/|goal text')).toEqual({ sign: '/', start: 0, query: '' });
    expect(search('and /go|')).toBeUndefined();
    expect(search('/usr/bin|')).toBeUndefined();
    expect(search('/goal now|')).toBeUndefined();
  });

  it('is a name behind an @, but not in an address', () => {
    expect(search('look at @rep|')).toEqual({ sign: '@', start: 8, query: 'rep' });
    expect(search('(@sales rep|')).toEqual({ sign: '@', start: 1, query: 'sales rep' });
    expect(search('mail@example|')).toBeUndefined();
    expect(search('@one\nnext|')).toBeUndefined();
    expect(search('see you @|')).toEqual({ sign: '@', start: 8, query: '' });
    expect(search('see you @ 5|')).toBeUndefined();
  });

  it('ends when the name is written', () => {
    const mentions = { 'Sales report': '[@Sales report](/chat?conversation=1)' };
    expect(search('see @Sales report| and', mentions)).toBeUndefined();
    expect(search('see @Sales report and more|', mentions)).toBeUndefined();
    expect(search('see @Sales reports|', mentions)).toEqual({ sign: '@', start: 4, query: 'Sales reports' });
  });
});

describe('putting words into the text', () => {
  it('keeps a space on both sides', () => {
    expect(writeInto('onetwo', 3, 3, 'said')).toEqual({ text: 'one said two', cursor: 8 });
    expect(writeInto('', 0, 0, 'said')).toEqual({ text: 'said', cursor: 4 });
    expect(writeInto('one two', 0, 3, 'said')).toEqual({ text: 'said two', cursor: 4 });
  });

  it('puts the found name in place of what was typed', () => {
    const typed = at('ask @sal| about it');
    expect(writeFound(typed.text, searchAt(typed.text, typed.cursor)!, '@Sales')).toEqual({ text: 'ask @Sales about it', cursor: 11 });
  });

  it('gives two things of the same name two names', () => {
    const mentions = { Plan: 'words of the first' };
    expect(freeName('Plan', 'words of the first', mentions)).toBe('Plan');
    expect(freeName('Plan', 'words of the second', mentions)).toBe('Plan (2)');
    expect(freeName('a @ b\nc', 'words', {})).toBe('a b c');
  });
});

it('a text is too long for the box when the window does not hold it', () => {
  const room = { rows: 30, columns: 80 };
  expect(isHigherThan('short', room)).toBe(false);
  expect(isHigherThan('line\n'.repeat(31), room)).toBe(true);
  expect(isHigherThan('x'.repeat(200_000), room)).toBe(true);
  expect(isHigherThan('x'.repeat(80 * 29), room)).toBe(false);
});

it('marks names and the word that turns workflows on, and leaves out no letter', () => {
  const mentions = { Plan: 'one', 'Plan B': 'two' };
  const text = 'Ultracode this with @Plan B and @Plan';
  const parts = markedParts(text, mentions);
  expect(parts.filter(({ isMarked }) => isMarked).map(part => part.text)).toEqual(['Ultracode', '@Plan B', '@Plan']);
  expect(parts.map(part => part.text).join('')).toBe(text);
});
