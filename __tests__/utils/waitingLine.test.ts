/** The one waiting line behind archives, chat logs, run resources, app tasks and voice: nobody is refused, nobody waits for ever. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { WaitingLine, waitingLine } from '@/utils/waitingLine';

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { opened, open };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

it('works through ten thousand callers in the order they came, never more at once than there are places', async () => {
  const line = new WaitingLine({ places: () => 3 });
  const order: number[] = [];
  let atOnce = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 10_000 }, (_, index) => line.run(async () => {
    order.push(index);
    most = Math.max(most, ++atOnce);
    await Promise.resolve();
    atOnce--;
  })));
  expect(order).toEqual(Array.from({ length: 10_000 }, (_, index) => index));
  expect(most).toBe(3);
  expect(line.state).toEqual({ working: 0, waiting: 0, used: 0 });
});

it('lets a caller leave with its own reason, runs nothing for it, and lets the next one move up', async () => {
  const line = new WaitingLine({ places: () => 1 });
  const { opened, open } = gate();
  const working = line.run(() => opened);
  const leaving = new AbortController();
  const never = jest.fn();
  const left = line.run(never, { signal: leaving.signal });
  const alsoLeft = line.run(never, { signal: leaving.signal });
  const next = line.run(() => 'next');
  const reason = new Error('the person closed the page');
  leaving.abort(reason);
  await expect(left).rejects.toBe(reason);
  await expect(alsoLeft).rejects.toBe(reason);
  await expect(line.run(never, { signal: leaving.signal })).rejects.toBe(reason);
  open();
  await expect(next).resolves.toBe('next');
  await working;
  expect(never).not.toHaveBeenCalled();
  expect(line.state).toEqual({ working: 0, waiting: 0, used: 0 });
});

it('keeps waiting for hours while others come and go', async () => {
  jest.useFakeTimers();
  try {
    const line = new WaitingLine({ places: () => 1 });
    const minutes = 2 * 60;
    const work = Array.from({ length: minutes * 3 }, () => line.run(() => { const { opened, open } = gate(); setTimeout(open, 20_000); return opened; }));
    let served = false;
    const last = line.run(() => { served = true; });
    await jest.advanceTimersByTimeAsync((minutes * 60 - 1) * 1000);
    expect(served).toBe(false);
    expect(line.state.working).toBe(1);
    await jest.advanceTimersByTimeAsync(2_000);
    await Promise.all([...work, last]);
    expect(served).toBe(true);
  } finally { jest.useRealTimers(); }
});

it('lets the oldest one go ahead when nothing moves, so work that waits for a waiting one gets done', async () => {
  jest.useFakeTimers();
  try {
    const line = new WaitingLine({ places: () => 4, placesPerGroup: () => 1 });
    const { opened, open } = gate();
    const holder = line.run(() => opened, { group: 'a' });
    const helper = line.run(open, { group: 'a' });
    await jest.advanceTimersByTimeAsync(60_000);
    await Promise.all([holder, helper]);

    const full = new WaitingLine({ places: () => 1, room: () => 10 });
    const hanging = gate();
    const hangs = full.run(() => hanging.opened, { size: 10 });
    const order: number[] = [];
    const waiting = [1, 2, 3].map(index => full.run(async () => { order.push(index); await hanging.opened; }, { size: 10 }));
    await jest.advanceTimersByTimeAsync(31_000);
    expect(order).toEqual([1]);
    await jest.advanceTimersByTimeAsync(31_000);
    expect(order).toEqual([1, 2]);
    hanging.open();
    await Promise.all([hangs, ...waiting]);
    expect(full.state).toEqual({ working: 0, waiting: 0, used: 0 });
  } finally { jest.useRealTimers(); }
});

it('lets nobody go ahead of work that always ends, however long it takes', async () => {
  jest.useFakeTimers();
  try {
    const line = new WaitingLine({ places: () => 1, alwaysEnds: true });
    const { opened, open } = gate();
    const working = line.run(() => opened);
    const next = jest.fn();
    const waiting = line.run(next);
    await jest.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(next).not.toHaveBeenCalled();
    open();
    await Promise.all([working, waiting]);
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('gives the place back when the work fails', async () => {
  const line = new WaitingLine({ places: () => 1, room: () => 10 });
  const failure = new Error('disk trouble');
  await expect(line.run(share => { share.grow(500); throw failure; }, { size: 5, group: 'a' })).rejects.toBe(failure);
  expect(line.state).toEqual({ working: 0, waiting: 0, used: 0 });
  await expect(line.run(() => 'fine', { group: 'a' })).resolves.toBe('fine');
});

it('keeps to the room, but lets work larger than the whole room go when it is alone', async () => {
  const line = new WaitingLine({ places: () => 8, room: () => 100 });
  const { opened, open } = gate();
  const started: string[] = [];
  const small = line.run(async () => { started.push('small'); await opened; }, { size: 60 });
  const huge = line.run(async () => { started.push('huge'); expect(line.state.working).toBe(1); }, { size: 5_000 });
  const later = line.run(async () => { started.push('later'); }, { size: 1 });
  await turn();
  expect(started).toEqual(['small']);
  open();
  await Promise.all([small, huge, later]);
  expect(started).toEqual(['small', 'huge', 'later']);
});

it('never stands still because room is used by something that has no place', async () => {
  const line = new WaitingLine({ places: () => 2, room: () => 100 });
  const kept = line.takeRoom(1_000);
  await expect(line.run(() => 'done', { size: 50 })).resolves.toBe('done');
  const { opened, open } = gate();
  const working = line.run(() => opened);
  let served = false;
  const waiting = line.run(() => { served = true; }, { size: 50 });
  await turn();
  expect(served).toBe(false);
  kept.release();
  kept.release();
  await waiting;
  expect(served).toBe(true);
  open();
  await working;
  expect(line.state.used).toBe(0);
});

it('notices room that comes free without anybody saying so', async () => {
  let room = 10;
  const line = new WaitingLine({ places: () => 4, room: () => room });
  const { opened, open } = gate();
  const working = line.run(() => opened, { size: 10 });
  const waiting = line.run(() => 'served', { size: 10 });
  room = 100;
  await expect(waiting).resolves.toBe('served');
  open();
  await working;
});

it('keeps one busy group from holding up the others', async () => {
  const line = new WaitingLine({ places: () => 4, placesPerGroup: () => 1 });
  const { opened, open } = gate();
  const order: string[] = [];
  const slow = [0, 1, 2].map(index => line.run(async () => { order.push(`slow ${index}`); await opened; }, { group: 'slow' }));
  await line.run(() => { order.push('quick'); }, { group: 'quick' });
  expect(order).toEqual(['slow 0', 'quick']);
  open();
  await Promise.all(slow);
  expect(order).toEqual(['slow 0', 'quick', 'slow 1', 'slow 2']);
});

it('never lets work wait behind itself, however deep it is nested and however many do it at once', async () => {
  const line = new WaitingLine({ places: () => 2 });
  const nested = (depth: number): Promise<number> => line.run(async () => {
    await turn();
    return depth === 0 ? 0 : 1 + await nested(depth - 1);
  });
  await expect(Promise.all(Array.from({ length: 6 }, () => nested(10)))).resolves.toEqual(Array(6).fill(10));
  expect(line.state).toEqual({ working: 0, waiting: 0, used: 0 });
});

it('keeps the places of two lines apart, and knows its own again behind the other', async () => {
  const [first, second] = [new WaitingLine({ places: () => 1 }), new WaitingLine({ places: () => 1 })];
  await first.run(() => second.run(async () => {
    expect([first.state.working, second.state.working]).toEqual([1, 1]);
    await first.run(() => second.run(() => expect([first.state.working, second.state.working]).toEqual([1, 1])));
  }));
  expect([first.state.working, second.state.working]).toEqual([0, 0]);
});

it('does not lend a place to work that goes on after its owner finished', async () => {
  const line = new WaitingLine({ places: () => 1 });
  const { opened, open } = gate();
  let late!: Promise<string>;
  await line.run(async () => { late = turn().then(() => line.run(() => 'late')); });
  const working = line.run(() => opened);
  await turn();
  await turn();
  expect(line.state).toMatchObject({ working: 1, waiting: 1 });
  open();
  await working;
  await expect(late).resolves.toBe('late');
});

it('runs each caller in its own async context, also when another one makes room', async () => {
  const workspace = new AsyncLocalStorage<string>();
  const line = new WaitingLine({ places: () => 1 });
  await expect(Promise.all(['a', 'b', 'c'].map(name => workspace.run(name, () => line.run(async () => {
    await turn();
    return workspace.getStore();
  }))))).resolves.toEqual(['a', 'b', 'c']);
});

it('is one line for every copy of the module that asks for it by name', () => {
  const size = { places: () => 1 };
  expect(waitingLine('test: one name', size)).toBe(waitingLine('test: one name', { places: () => 9 }));
  expect(waitingLine('test: another name', size)).not.toBe(waitingLine('test: one name', size));
});

it('gives a place to work that ends in another function, and takes it back once', async () => {
  let places = 1;
  const line = new WaitingLine({ places: () => places });
  const entered: string[] = [];
  const ask = (name: string, signal?: AbortSignal) => line.take({ signal }).then(giveBack => { entered.push(name); return giveBack; });
  const stopped = new AbortController();
  const giveBack = await ask('a');
  const leaving = ask('b', stopped.signal);
  const waiting = ['c', 'd', 'e'].map(name => ask(name));
  stopped.abort(new Error('the run ended'));
  await expect(leaving).rejects.toThrow('the run ended');
  await expect(line.take({ signal: stopped.signal })).rejects.toThrow('the run ended');
  expect(entered).toEqual(['a']);
  places = 2;
  giveBack();
  giveBack();
  await turn();
  expect(entered).toEqual(['a', 'c', 'd']);
  (await waiting[0])();
  await turn();
  expect(entered).toEqual(['a', 'c', 'd', 'e']);
});
