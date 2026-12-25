import { readAhead } from '@/utils/readAhead';
import { nextTurn } from '../helpers/waitFor';

const all = async <R,>(source: AsyncIterable<R>): Promise<R[]> => {
  const items: R[] = [];
  for await (const item of source) items.push(item);
  return items;
};

it('gives everything in order and reads a few at a time, never all', async () => {
  let reading = 0;
  let most = 0;
  const numbers = Array.from({ length: 500 }, (_, index) => index);
  const read = await all(readAhead(numbers, async (number) => {
    most = Math.max(most, ++reading);
    for (let turn = 0; turn < number % 3; turn += 1) await nextTurn();
    reading -= 1;
    return number;
  }));
  expect(read).toEqual(numbers);
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(16);
});

it('gives what comes before an item that fails, and then its error', async () => {
  const seen: number[] = [];
  await expect((async () => {
    for await (const number of readAhead([1, 2, 3], async (item) => {
      if (item === 2) throw new Error('not readable');
      return item;
    })) seen.push(number);
  })()).rejects.toThrow('not readable');
  expect(seen).toEqual([1]);
});
