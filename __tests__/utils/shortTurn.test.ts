/** Long work gives others a turn, however much of it runs at once. */
import { inShortTurns, inTurn, shortTurn, sortInShortTurns } from '@/utils/shortTurn';

/** Only the work itself makes this clock go on. On a real one, other programs on a busy computer count as long work. */
let clock = 0;
const busy = (ms: number) => { clock += ms; };
beforeEach(() => { jest.spyOn(performance, 'now').mockImplementation(() => clock); });
afterEach(() => { jest.restoreAllMocks(); });

async function longestPause(work: () => Promise<unknown>): Promise<number> {
  let [longest, last] = [0, performance.now()];
  const look = () => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
    next = setImmediate(look);
  };
  let next = setImmediate(look);
  await work();
  clearImmediate(next);
  return Math.max(longest, performance.now() - last);
}

it('lets others work in between, also while several long works run at once', async () => {
  const long = async () => { for (let step = 0; step < 20; step += 1) { await shortTurn(); busy(1); } };
  const pause = await longestPause(() => Promise.all(Array.from({ length: 20 }, long)));
  expect(pause).toBeLessThan(10);
});

it('goes through a long list in short turns', async () => {
  const seen: number[] = [];
  const list = Array.from({ length: 5_000 }, (_, index) => index);
  const pause = await longestPause(() => inShortTurns(list, (item, index) => { busy(0.02); seen.push(item + index); }));
  expect(seen).toEqual(list.map(index => index * 2));
  expect(pause).toBeLessThan(20);
});

it('sorts a long list in short turns', async () => {
  const list = Array.from({ length: 5_000 }, (_item, index) => (index * 7919) % 5_000);
  let sorted: number[] = [];
  const pause = await longestPause(async () => {
    sorted = await sortInShortTurns(list, (left, right) => { busy(0.002); return left - right; });
  });
  expect(sorted).toEqual(Array.from({ length: 5_000 }, (_item, index) => index));
  expect(pause).toBeLessThan(20);
});

it('also keeps many works with one long step each apart', async () => {
  const pause = await longestPause(() => Promise.all(Array.from({ length: 40 }, async () => { await shortTurn(); busy(4); })));
  expect(pause).toBeLessThan(15);
});

it('starts many calls one after the other in short turns', async () => {
  const started: number[] = [];
  const pause = await longestPause(() => Promise.all(Array.from({ length: 100 }, (_, at) => inTurn(async () => { busy(1); started.push(at); return at; }))));
  expect(started).toEqual(Array.from({ length: 100 }, (_, at) => at));
  expect(pause).toBeLessThan(5);
});

it('goes on after a call that failed', async () => {
  await expect(inTurn(async () => { throw new Error('no'); })).rejects.toThrow('no');
  await expect(inTurn(async () => 'yes')).resolves.toBe('yes');
});
