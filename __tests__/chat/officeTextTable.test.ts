import { markdownTable } from '@/backend/services/chatAttachments/officeText';

/** Splits a Markdown table row into its cells the way a Markdown reader does: an unescaped `|` ends a cell. */
function cellsOf(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  for (let index = 1; index < row.length - 1; index += 1) {
    const character = row[index];
    if (character === '\\') { current += row.slice(index, index + 2); index += 1; continue; }
    if (character === '|') { cells.push(current.trim()); current = ''; continue; }
    current += character;
  }
  cells.push(current.trim());
  return cells;
}

test('a cell with pipes and backslashes stays one cell', () => {
  const table = markdownTable([['name', 'path'], ['a|b', 'C:\\temp\\|x'], ['ends with \\', 'next']]);
  const [, , first, second] = table.split('\n');
  expect(first).toBe('| a\\|b | C:\\\\temp\\\\\\|x |');
  expect(cellsOf(first)).toHaveLength(2);
  expect(cellsOf(second)).toEqual(['ends with \\\\', 'next']);
});
