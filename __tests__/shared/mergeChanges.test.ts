import { mergeChanges } from '@/shared/utils/mergeChanges';

const base = { name: 'Ada', mission: 'Answer mail', limits: { rounds: 3, days: 1 }, apps: [{ ref: 'mail', tools: 1 }, { ref: 'calendar', tools: 1 }] };

describe('two changes that started from the same state', () => {
  it('keeps both when they changed different parts', () => {
    expect(mergeChanges(base, { ...base, name: 'Ava' }, { ...base, mission: 'Answer calls', limits: { rounds: 3, days: 7 } }))
      .toEqual({ ...base, name: 'Ava', mission: 'Answer calls', limits: { rounds: 3, days: 7 } });
  });

  it('lets mine count where both changed the same part, down to one value', () => {
    expect(mergeChanges(base, { ...base, limits: { rounds: 5, days: 1 } }, { ...base, limits: { rounds: 9, days: 7 } }).limits)
      .toEqual({ rounds: 5, days: 7 });
  });

  it('never mixes what belongs together', () => {
    const binding = (mode: string, flow: string) => ({ binding: { mode, flow } });
    expect(mergeChanges(binding('copy', 'a'), binding('shared', 'a'), binding('copy', 'b'), ['binding'])).toEqual(binding('shared', 'a'));
  });

  it('merges named lists item by item: added, removed, changed and moved', () => {
    const [mail, calendar] = base.apps;
    const mine = { ...base, apps: [calendar, { ...mail, tools: 2 }, { ref: 'notes', tools: 1 }] };
    const theirs = { ...base, apps: [mail, { ref: 'files', tools: 1 }] };
    expect(mergeChanges(base, mine, theirs).apps).toEqual([{ ...mail, tools: 2 }, { ref: 'files', tools: 1 }, { ref: 'notes', tools: 1 }]);
  });

  it('keeps what one side deleted and the other changed', () => {
    const [mail, calendar] = base.apps;
    expect(mergeChanges(base, { ...base, apps: [mail] }, { ...base, apps: [mail, { ...calendar, tools: 9 }] }).apps)
      .toEqual([mail, { ...calendar, tools: 9 }]);
    expect(mergeChanges(base, { ...base, apps: [mail, { ...calendar, tools: 9 }] }, { ...base, apps: [mail] }).apps)
      .toEqual([mail, { ...calendar, tools: 9 }]);
  });

  it('takes a list without names as one value', () => {
    expect(mergeChanges({ days: [1, 2] }, { days: [1, 3] }, { days: [2, 2] })).toEqual({ days: [1, 3] });
  });
});
