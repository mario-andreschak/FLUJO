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
  const blocks = (one: string) => blocksOf(one).map(block => block.kind === 'markdown' ? block.text.trimEnd() : { ...block, pieces: block.pieces.map(piece => piece.trimEnd()) });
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
  const [{ text, targets }] = sections;
  expect(text).not.toContain('[ref]: https://example.com');
  expect(blocksOf(text, targets)[0]).toMatchObject({ text: expect.stringContaining('[ref]: https://example.com') });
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

const block = (code: string) => `Look:\n\n\`\`\`ts\n${code}\n\`\`\`\n\nThat is all.`;

it('takes nothing in code for the target of a link', () => {
  const lines = many(at => `  [Status.Number${at}]: 'the text of ${at}', // note ${at}\n  [Other${at}]: 'x',`, 400);
  const drawn = (code: string) => JSON.stringify(sectionsOf(block(code)).map(({ text, targets, wholeCode }) => [blocksOf(text, targets), wholeCode]));
  expect(drawn(lines)).toBe(drawn(lines.replaceAll(']:', ']=')).replaceAll(']=', ']:'));
  expect(sectionsOf(block(lines))[0].wholeCode).toBe(`${lines}\n`);
});

it.each(['in code', 'as text'])('does not grow with a log %s', kind => {
  const log = many(at => `[2026-12-26 10:00:${at % 60}]: something happened in part ${at} of it`, 15_000);
  const sections = sectionsOf(kind === 'in code' ? block(log) : log);
  const letters = sections.reduce((sum, { text, targets = '' }) => sum + text.length + targets.length, 0);
  expect(letters).toBeLessThan(log.length * 1.1);
});

it('keeps the pieces of code beside a real target, and gives each part only the targets it names', () => {
  const code = `\`\`\`ts\n${many(at => `const number${at} = ${at};`, 2_000)}\n\`\`\``;
  const sections = sectionsOf(`See [the page][Ref].\n\n[ref]: https://example.com "A page"\n[other]: <https://example.com/b c>\n\n${code}\n\nAnd [other].`);
  expect(sections.map(({ targets }) => targets)).toEqual([
    '[ref]: https://example.com "A page"\n[other]: <https://example.com/b c>', ...sections.slice(1, -1).map(() => ''), '[other]: <https://example.com/b c>',
  ]);
  expect(blocksOf(sections[0].text, sections[0].targets).map(({ kind }) => kind)).toEqual(['markdown', 'markdown', 'code']);
  expect(blocksOf(sections.at(-1)!.text, sections.at(-1)!.targets).at(-1)).toEqual({ kind: 'markdown', text: 'And [other].\n\n[other]: <https://example.com/b c>' });
});

it('cuts five million letters without an empty line in a moment', () => {
  const text = many(at => `{"line": ${at}, "text": "${words}"}`, 70_000);
  expect(text.length).toBeGreaterThan(5_000_000);
  const begun = performance.now();
  sectionsOf(text);
  expect(performance.now() - begun).toBeLessThan(1_000);
});
