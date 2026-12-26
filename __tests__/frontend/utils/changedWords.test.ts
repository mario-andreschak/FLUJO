import { changedWords, type TextPart } from '@/frontend/utils/changedWords';

const marked = (parts: readonly TextPart[]) => parts.map(({ text, isChanged }) => isChanged ? `[${text.trimEnd()}]${text.slice(text.trimEnd().length)}` : text).join('');
const shown = (before: string, after: string) => {
  const parts = changedWords(before, after);
  return [marked(parts.before), marked(parts.after)];
};

describe('the changed words of two texts', () => {
  it.each([
    ['one word', 'Write a short answer.', 'Write a friendly answer.', 'Write a [short] answer.', 'Write a [friendly] answer.'],
    ['a sentence put in', 'Read it. Answer it.', 'Read it. Check it twice. Answer it.', 'Read it. Answer it.', 'Read it. [Check it twice.] Answer it.'],
    ['words that stand there often', 'the a the b the', 'the a the c the', 'the a the [b] the', 'the a the [c] the'],
    ['words that changed places', 'one two three', 'three one two', 'one two [three]', '[three] one two'],
    ['a language without spaces', '写一个短回答', '写一个长回答', '写一个[短]回答', '写一个[长]回答'],
    ['nothing in common', 'Yes', 'No', '[Yes]', '[No]'],
  ])('%s', (_what, before, after, markedBefore, markedAfter) => {
    expect(shown(before, after)).toEqual([markedBefore, markedAfter]);
  });

  it('keeps every sign of both texts, and is quick with long ones', () => {
    const before = Array.from({ length: 50_000 }, (_, index) => `word${index % 7_000}`).join(' ');
    const after = `${before.slice(0, 90_000)} something new ${before.slice(100_000)}`;
    const parts = changedWords(before, after);
    expect(parts.before.map(({ text }) => text).join('')).toBe(before);
    expect(parts.after.map(({ text }) => text).join('')).toBe(after);
  });
});
