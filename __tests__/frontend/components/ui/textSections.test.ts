import { blocksOf } from '@/frontend/components/ui/textBlocks';
import { sectionsOf } from '@/frontend/components/ui/textSections';

const many = (line: (at: number) => string, count: number) => Array.from({ length: count }, (_, at) => line(at)).join('\n');
const words = 'Every word of a long answer stands where it stood. ';
const paragraph = (at: number) => `## Part ${at}\n\n${words.repeat(12)}\n\n- one\n- two\n\n\`\`\`ts\nconst part = ${at};\n\n# no heading\n\`\`\`\n`;

/** Everything of the text that is drawn, without what only makes it Markdown. */
const wordsIn = (texts: string[]) => texts.flatMap(text => text.match(/[\p{L}\p{N}]+/gu) ?? []);

it('leaves a text alone that is drawn at once', () => {
  const text = many(paragraph, 10);
  expect(sectionsOf(text).map(section => section.text)).toEqual([text]);
});

it('cuts a long text only between blocks, so the sections together read like the text', () => {
  const text = many(paragraph, 120);
  const sections = sectionsOf(text);
  expect(sections.length).toBeGreaterThan(5);
  expect(sections.map(section => section.text).join('')).toBe(text);
  const blocks = (one: string) => blocksOf(one).map(block => block.kind === 'markdown' ? block.text.trimEnd() : block);
  expect(sections.flatMap(section => blocks(section.text))).toEqual(blocks(text));
});

it.each([
  ['code', `\`\`\`ts\n${many(at => `const number${at} = ${at};`, 4_000)}\n\`\`\``],
  ['a table', `| a | b |\n| --- | --- |\n${many(at => `| row${at} | cell${at} |`, 4_000)}`],
  ['a list', many(at => `- item${at} of it`, 4_000)],
  ['one paragraph', many(at => `word${at}`, 9_000).replaceAll('\n', ' ')],
  ['one word', 'x'.repeat(90_000)],
])('cuts %s that is longer than a section, and loses nothing', (_name, text) => {
  const sections = sectionsOf(text);
  expect(sections.length).toBeGreaterThan(3);
  expect(Math.max(...sections.map(section => section.text.length))).toBeLessThan(17_000);
  expect(new Set(sections.map(section => blocksOf(section.text)[0].kind)).size).toBe(1);
  const drawn = wordsIn(sections.map(section => section.text)).filter(word => !['a', 'b', 'ts'].includes(word));
  expect(drawn.join('')).toBe(wordsIn([text]).filter(word => !['a', 'b', 'ts'].includes(word)).join(''));
});

it('gives the whole code where a cut one begins, and says where it only goes on', () => {
  const code = `${many(at => `const number${at} = ${at};`, 2_000)}\n`;
  const [first, ...rest] = sectionsOf(`Look:\n\n\`\`\`ts\n${code}\`\`\`\n\nDone.`);
  expect([first.isInCode, first.wholeCode === code]).toEqual([false, true]);
  expect(rest.map(section => section.isInCode)).toEqual(rest.map(() => true));
});

it('never cuts a letter in two', () => {
  const sections = sectionsOf('\u{1F600}'.repeat(20_000));
  expect(sections.every(section => section.text.isWellFormed())).toBe(true);
});

it('keeps what a link names, wherever that stands', () => {
  const sections = sectionsOf(`See [the page][ref].\n\n${many(paragraph, 120)}\n\n[ref]: https://example.com\n`);
  expect(sections[0].text).toContain('[ref]: https://example.com');
});

it('leaves the finished sections as they are while the text grows', () => {
  const text = `${many(paragraph, 40)}\n\`\`\`\n${'a line of code\n'.repeat(1_500)}\`\`\`\n${many(paragraph, 40)}`;
  let before = sectionsOf('');
  for (let end = 1; end <= text.length; end += 97) {
    const now = sectionsOf(text.slice(0, end));
    expect(now.slice(0, before.length - 1).map(section => section.text)).toEqual(before.slice(0, -1).map(section => section.text));
    before = now;
  }
});

it('cuts five million letters in a moment', () => {
  const text = many(paragraph, 7_000);
  expect(text.length).toBeGreaterThan(4_500_000);
  const begun = performance.now();
  sectionsOf(text);
  expect(performance.now() - begun).toBeLessThan(1_000);
});
