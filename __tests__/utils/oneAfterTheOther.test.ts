import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

const line = new Map<string, Promise<unknown>>();

test('tasks of one key run in their order, also after one that failed; other keys do not wait', async () => {
  const seen: string[] = [];
  let endFirst!: () => void;
  const first = oneAfterTheOther(line, 'a', async () => {
    seen.push('a1 starts');
    await new Promise<void>(resolve => { endFirst = resolve; });
    seen.push('a1 ends');
    throw new Error('a1 failed');
  });
  const second = oneAfterTheOther(line, 'a', async () => { seen.push('a2'); return 2; });
  await oneAfterTheOther(line, 'b', async () => { seen.push('b1'); });
  expect(seen).toEqual(['a1 starts', 'b1']);
  endFirst();
  await expect(first).rejects.toThrow('a1 failed');
  await expect(second).resolves.toBe(2);
  expect(seen).toEqual(['a1 starts', 'b1', 'a1 ends', 'a2']);
});

test('nothing is kept of a line that has ended', async () => {
  await oneAfterTheOther(line, 'a', async () => undefined);
  await oneAfterTheOther(line, 'a', async () => { throw new Error('failed'); }).catch(() => undefined);
  expect(line.size).toBe(0);
});
