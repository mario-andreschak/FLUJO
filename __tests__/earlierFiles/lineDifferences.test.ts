import { lineDifferences } from '@/backend/services/earlierFiles/lineDifferences';

const textOf = (text: string) => ({ size: text.length, data: Buffer.from(text) });
const differences = (before: string, after: string) => lineDifferences(textOf(before), textOf(after));
const told = (before: string, after: string) => differences(before, after).lines.map(({ kind, text }) => `${{ added: '+', removed: '-', same: ' ', gap: '…' }[kind]}${text}`);

it('shows what came and went with a few lines around it', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `Zeile ${index}`);
  const changed = lines.with(9, 'neu').toSpliced(18, 1);
  expect(told(lines.join('\n'), changed.join('\n'))).toEqual([
    '…', ' Zeile 6', ' Zeile 7', ' Zeile 8', '-Zeile 9', '+neu', ' Zeile 10', ' Zeile 11', ' Zeile 12',
    '…', ' Zeile 15', ' Zeile 16', ' Zeile 17', '-Zeile 18', ' Zeile 19',
  ]);
  expect(differences(lines.join('\n'), changed.join('\n')).lines.map(({ number }) => number)).toEqual([undefined, 7, 8, 9, 10, 10, 11, 12, 13, undefined, 16, 17, 18, 19, 19]);
});

it('knows files that begin, end and lines that lose only their end', () => {
  expect(told('', 'a\nb\n')).toEqual(['+a', '+b']);
  expect(told('a\nb\n', '')).toEqual(['-a', '-b']);
  expect(differences('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0, lines: [] });
  expect(told('a\nb', 'a\nb\n')).toEqual([' a', '-b', '+b']);
  expect(differences('a\r\nb\r\n', 'a\nb\n')).toMatchObject({ added: 2, removed: 2 });
});

it('takes out of the old lines what went and puts in what came, whatever was changed', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let round = 0; round < 300; round += 1) {
    const before = Array.from({ length: random(12) }, () => `${random(5)}\n`);
    const after = before.flatMap(line => [[line], [], [line, `${random(9)}\n`], [`${random(9)}\n`]][random(4)]);
    const { lines, added, removed } = differences(before.join(''), after.join(''));
    if (added + removed === 0) { expect(before).toEqual(after); continue; }
    for (const [text, kind] of [[before, 'removed'], [after, 'added']] as const) {
      const shown = lines.filter(line => line.kind === kind || line.kind === 'same');
      if (kind === 'added') for (const { text: line, number } of shown) expect(text[number! - 1]).toBe(`${line}\n`);
      if (!lines.some(line => line.kind === 'gap') && shown.length === text.length) expect(shown.map(line => `${line.text}\n`)).toEqual(text);
    }
    expect(before.length - removed + added).toBe(after.length);
  }
});

it('is as quick with two texts that have nothing in common', () => {
  const list = (part: string) => Array.from({ length: 60_000 }, (_, index) => `${part};${index % 30_000}`).join('\n');
  expect(differences(list('alt'), list('neu'))).toMatchObject({ added: 60_000, removed: 60_000 });
});
