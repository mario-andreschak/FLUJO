/** Long work gives others a turn, however much of it runs at once. */
import { inTurn, shortTurn } from '@/utils/shortTurn';

const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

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
  return longest;
}

it('lets others work in between, also while several long works run at once', async () => {
  const long = async () => { for (let step = 0; step < 20; step += 1) { await shortTurn(); busy(1); } };
  const pause = await longestPause(() => Promise.all(Array.from({ length: 20 }, long)));
  expect(pause).toBeLessThan(80);
});

it('also keeps many works with one long step each apart', async () => {
  const pause = await longestPause(() => Promise.all(Array.from({ length: 40 }, async () => { await shortTurn(); busy(4); })));
  expect(pause).toBeLessThan(60);
});

it('starts many calls one after the other in short turns', async () => {
  const started: number[] = [];
  const pause = await longestPause(() => Promise.all(Array.from({ length: 100 }, (_, at) => inTurn(async () => { busy(1); started.push(at); return at; }))));
  expect(started).toEqual(Array.from({ length: 100 }, (_, at) => at));
  expect(pause).toBeLessThan(50);
});

it('goes on after a call that failed', async () => {
  await expect(inTurn(async () => { throw new Error('no'); })).rejects.toThrow('no');
  await expect(inTurn(async () => 'yes')).resolves.toBe('yes');
});
