import { randomUUID } from 'node:crypto';
import { cutText } from '@/backend/execution/flow/modelTurnText';

const cut = (text: string): string[] => {
  const { pieces, rest } = cutText(text);
  return [...pieces, rest];
};

describe('cutText', () => {
  it('gives back every text and leaves ids whole, so a search through the pieces finds them', () => {
    const ids = Array.from({ length: 5_000 }, () => randomUUID());
    const pieces = cut(ids.map(id => `see ${id}`).join('\n'));
    expect(pieces.length).toBeGreaterThan(20);
    expect(pieces.join('')).toBe(ids.map(id => `see ${id}`).join('\n'));
    const found = new Set(pieces.flatMap(piece => piece.match(/[0-9a-f-]{36}/g) ?? []));
    expect(ids.filter(id => !found.has(id))).toEqual([]);
  });

  it('moves only the cuts beside a change', () => {
    const text = Array.from({ length: 5_000 }, () => randomUUID()).join(' ');
    const before = new Set(cut(text));
    const added = cut(`${text.slice(0, 90_000)}something new${text.slice(90_000)}`).filter(piece => !before.has(piece));
    expect(added.length).toBeLessThanOrEqual(3);
  });

  it('cuts text without a single gap too, but never inside a character of two halves', () => {
    for (const text of ['a'.repeat(1_000_000), '\u{1F980}'.repeat(200_000)]) {
      const pieces = cut(text);
      expect(pieces.join('')).toBe(text);
      expect(Math.max(...pieces.map(piece => piece.length))).toBeLessThan(100_000);
      expect(pieces.every(piece => piece.isWellFormed())).toBe(true);
    }
  });
});
