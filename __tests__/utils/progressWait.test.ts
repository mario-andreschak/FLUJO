import { createProgressSignal, waitWhileProgressing, type ProgressClock } from '@/utils/progressWait';

/** A clock the test moves by hand; `advance` fires every timer that falls due. */
function manualClock() {
  let now = 0;
  let timers: Array<{ at: number; fn: () => void }> = [];
  const clock: ProgressClock = {
    monotonicNow: () => now,
    setTimer(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return { clear: () => { timers = timers.filter(item => item !== timer); } };
    },
  };
  const advance = async (ms: number, step = ms) => {
    for (let moved = 0; moved < ms; moved += step) {
      now += step;
      const due = timers.filter(timer => timer.at <= now);
      timers = timers.filter(timer => timer.at > now);
      for (const timer of due) timer.fn();
      await Promise.resolve();
    }
  };
  return { clock, advance };
}

describe('waitWhileProgressing (#1675)', () => {
  it('returns the work as soon as it settles', async () => {
    const { clock } = manualClock();
    await expect(waitWhileProgressing(Promise.resolve(7), { allowedQuietMs: 1_000, clock }))
      .resolves.toEqual({ settled: true, value: 7 });
  });

  it('passes a rejection through', async () => {
    const { clock } = manualClock();
    await expect(waitWhileProgressing(Promise.reject(new Error('broken')), { allowedQuietMs: 1_000, clock }))
      .rejects.toThrow('broken');
  });

  it('gives up once the work has been quiet for longer than allowed', async () => {
    const { clock, advance } = manualClock();
    const outcome = waitWhileProgressing(new Promise(() => undefined), { allowedQuietMs: 1_000, clock });
    await advance(1_500, 250);
    await expect(outcome).resolves.toMatchObject({ settled: false });
  });

  it('keeps waiting while the work reports progress', async () => {
    const { clock, advance } = manualClock();
    const progress = createProgressSignal();
    let finish!: (value: string) => void;
    const outcome = waitWhileProgressing(new Promise<string>(resolve => { finish = resolve; }),
      { allowedQuietMs: 1_000, clock, progress });
    for (let round = 0; round < 8; round++) {
      await advance(750, 250);
      progress.advance();
    }
    finish('done');
    await expect(outcome).resolves.toEqual({ settled: true, value: 'done' });
  });

  it('does not count time this process spent frozen, unless told to', async () => {
    const frozen = manualClock();
    const starved = waitWhileProgressing(new Promise(() => undefined), { allowedQuietMs: 1_000, clock: frozen.clock });
    await frozen.advance(60_000, 30_000);
    let starvedOutcome: unknown = 'pending';
    void starved.then(value => { starvedOutcome = value; });
    await Promise.resolve();
    expect(starvedOutcome).toBe('pending');

    const wallClock = manualClock();
    const lease = waitWhileProgressing(new Promise(() => undefined),
      { allowedQuietMs: 1_000, clock: wallClock.clock, excludeFrozenTime: false });
    await wallClock.advance(30_000, 30_000);
    await expect(lease).resolves.toMatchObject({ settled: false });
  });
});
