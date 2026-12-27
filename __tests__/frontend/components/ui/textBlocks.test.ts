import { execFileSync } from 'node:child_process';
import { blocksOf, type TextBlock } from '@/frontend/components/ui/textBlocks';

// react-markdown is ESM, which Jest cannot load. So it runs beside it, as it runs in the browser.
const render = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
const html = text => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text));
let input = '';
for await (const chunk of process.stdin) input += chunk;
const rendered = {
  markdown: ({ text }) => html(text),
  code: ({ pieces }) => renderToStaticMarkup(createElement('pre', null, createElement('code', null, pieces.join('')))),
  list: ({ pieces, start }) => pieces.map(html).join('').replace(/\\n<\\/(ul|ol)><\\1[^>]*>/g, '')
    .replace(/^<ol[^>]*>/, start === 1 ? '<ol>' : '<ol start="' + start + '">'),
  table: ({ pieces }) => pieces.map(html).join('').replace(/<\\/tbody><\\/table><table><thead>.*?<\\/thead><tbody>/gs, ''),
};
const plain = text => text.replace(/<code class="[^"]*">/g, '<code>');
console.log(JSON.stringify(JSON.parse(input).map(({ whole, blocks }) => ({
  whole: plain(html(whole)),
  blocks: plain(blocks.map(block => rendered[block.kind](block)).join('\\n')),
}))));
`;

function rendered(texts: string[]): Array<{ whole: string; blocks: string }> {
  const input = JSON.stringify(texts.map(text => ({ whole: text, blocks: blocksOf(text) })));
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', render], {
    input, encoding: 'utf8', maxBuffer: Infinity,
  }));
}

const fragments = [
  'A line.\nAnother **line** of it.',
  '# A heading\nand words right behind it',
  '- one\n- two\n\n  more about two\n- three',
  '1. first\n2. second\n   - inside\n\n     deeper',
  '1) other numbers',
  '```ts\nconst a = 1;\n\n\n# no heading\n- no list\n```',
  '  ~~~\n  indented\nless\n  ~~~',
  '- with code\n\n  ```js\n  let b;\n\n  let c;\n  ```\n\n  and words',
  '- item\n\n ```\n a\n\nb\n ```',
  '    code by indenting\n\n    more of it',
  '> quoted\n> more\n\n> another quote',
  '| a | b |\n| --- | --- |\n| 1 | 2 |',
  'Title\n===',
  '***',
  '- [ ] open\n- [x] done',
  '  - indented\n\n    with more\n  - and another',
  '<div>\n\ninside\n\n</div>',
  '<!-- a\n\nremark -->',
  'See [the page][ref] and a note[^1].',
  '[ref]: https://example.com\n\n[^1]: The note.\n\n    More of the note.',
  '````\n```\ninside\n```\n````',
  '```\nnever closed\n\nstill code',
];

const many = (line: (at: number) => string, count = 130) => Array.from({ length: count }, (_, at) => line(at)).join('\n');
const longBlocks: Array<[kind: string, text: string]> = [
  ['list', many(at => `- item ${at}`)],
  ['list', many(at => `${at + 7}. item\n    - inside\n      goes on`, 90)],
  ['list', many(at => `* item\n\n  \`\`\`\n  - code ${at}\n\n  \`\`\``, 90)],
  ['table', `| a | b |\n| :-- | --- |\n${many(at => `| ${at} | **two** |`)}`],
  ['markdown', `${many(at => `- item ${at}`)}\n# and words behind it`],
  ['markdown', `${many(at => `- item ${at}`)}\n* another list`],
  ['markdown', `${many(at => `- item ${at}`)}\n- - -`],
  ['markdown', many(at => `${at + 1}. item\n   - beside it from 10 on`, 90)],
  ['markdown', `| a | b |\n| --- | --- |\n${many(at => `| ${at} | two |`)}\n# and words behind it`],
];

describe('blocksOf', () => {
  it('cuts long lists and tables into pieces that read the same, and leaves alone what is not one of them', () => {
    const texts = longBlocks.map(([, text]) => text);
    rendered(texts).forEach(({ whole, blocks }, index) => {
      expect(blocksOf(texts[index]).map(({ kind }) => kind)).toEqual([longBlocks[index][0]]);
      expect(blocks).toBe(whole);
    });
  });

  it('leaves the finished items of a long list as they are when an empty line comes between later ones', () => {
    const text = `${many(at => `- item ${at}`, 100)}\n\n- the last item`;
    const [{ whole, blocks }] = rendered([text]);
    expect(blocks).toContain('<li>item 0</li>');
    const withoutParagraphs = (html: string) => html.replace(/<li>\n<p>(.*?)<\/p>\n<\/li>/g, '<li>$1</li>');
    expect(withoutParagraphs(blocks)).toBe(withoutParagraphs(whole));
  });

  it.each(longBlocks.slice(0, 4))('is a %s from its first lines on, and changes only the last piece while it grows', (kind, text) => {
    const lines = text.split('\n');
    let before: string[] = [];
    for (let end = lines.slice(0, 3).join('\n').length; end <= text.length; end += 1) {
      const [block] = blocksOf(text.slice(0, end));
      expect([text.slice(end - 20, end), block.kind]).toEqual([text.slice(end - 20, end), kind]);
      const pieces = 'pieces' in block ? block.pieces : [];
      expect(pieces.slice(0, Math.max(before.length - 1, 0))).toEqual(before.slice(0, -1));
      before = pieces;
    }
    expect(before.length).toBeGreaterThan(2);
  });

  it('begins the pieces of an indented list with their items', () => {
    const [block] = blocksOf('  - one\n    more about one\n  - two');
    expect(block).toEqual({ kind: 'list', pieces: ['- one\n  more about one\n- two'] });
  });

  it('reads the same block by block as all at once', () => {
    const texts = fragments.flatMap(one => [one, ...fragments.flatMap(other => [`${one}\n\n${other}`, `${one}\n${other}`])]);
    rendered(texts).forEach(({ whole, blocks }, index) => {
      expect({ text: texts[index], html: blocks }).toEqual({ text: texts[index], html: whole });
    });
  });

  it('reads every beginning of a text the same, as it is while the text is being written', () => {
    const text = fragments.slice(0, 16).join('\n\n');
    const lines = text.split('\n');
    const texts = lines.flatMap((_, at) => {
      const written = lines.slice(0, at + 1).join('\n');
      return [written, `${written}\n`, written.slice(0, -1)];
    });
    rendered(texts).forEach(({ whole, blocks }, index) => {
      expect({ text: texts[index], html: blocks }).toEqual({ text: texts[index], html: whole });
    });
  });

  it('leaves the finished blocks as they are while the text grows', () => {
    const text = `Words.\n\n- a list\n- of two\n\n\`\`\`\n${'a line\n'.repeat(350)}\`\`\`\n\nThe end.`;
    let before: TextBlock[] = [];
    for (let end = 1; end <= text.length; end += 7) {
      const now = blocksOf(text.slice(0, end));
      expect(now.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
      before = now;
    }
    const code = before.find(block => block.kind === 'code');
    expect(code?.kind === 'code' && code.pieces.length).toBe(18);
  });
});
