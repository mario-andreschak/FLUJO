import { barsOf, periodIn, periodNamed, periodOfDays } from '@/frontend/components/usage/period';
import { summary } from './usageFixtures';

const TODAY = '2026-12-24';
const busy = (date: string) => ({ date, summary: summary({ runs: 1 }) });

describe('the days a person looks at', () => {
  it('are the last 7 days unless the address says otherwise', () => {
    const at = (address: string) => periodIn(new URLSearchParams(address), TODAY);
    expect(at('')).toEqual({ name: '7', from: '2026-12-18', to: TODAY });
    expect(at('period=nonsense')).toEqual(at(''));
    expect(at('period=month')).toEqual({ name: 'month', from: '2026-12-01', to: TODAY });
    expect(at('from=2026-02-03&to=2026-02-01')).toEqual({ name: 'days', from: '2026-02-01', to: '2026-02-03' });
    expect(at('from=2026-02-30x')).toEqual(at(''));
  });

  it('can be one day, given in either field, in any order', () => {
    expect(periodOfDays('', '2026-05-01')).toEqual({ name: 'days', from: '2026-05-01', to: '2026-05-01' });
    expect(periodOfDays('', '')).toBeUndefined();
  });
});

describe('the bars of a chart', () => {
  it('stand for every day, also the quiet ones', () => {
    const { step, bars } = barsOf([busy('2026-12-20')], periodNamed('7', TODAY));
    expect(step).toBe('day');
    expect(bars.map(({ from }) => from)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
    expect(bars.map(({ days }) => days.length)).toEqual([0, 0, 1, 0, 0, 0, 0]);
  });

  it('become weeks and months for a long time, and no day is lost or counted twice', () => {
    const weeks = barsOf([], periodNamed('90', TODAY));
    expect(weeks.step).toBe('week');
    expect(weeks.bars.at(-1)).toMatchObject({ from: '2026-12-18', to: TODAY });
    expect(weeks.bars.slice(1).every(({ from }, index) => Date.parse(from) - Date.parse(weeks.bars[index].to) === 86_400_000)).toBe(true);

    const months = barsOf([busy('2025-03-10'), busy('2025-03-12')], { name: 'all', from: '1970-01-01', to: TODAY });
    expect(months.step).toBe('month');
    expect(months.bars[0]).toMatchObject({ from: '2025-03-10', to: '2025-03-31', days: [{ date: '2025-03-10' }, { date: '2025-03-12' }] });
  });

  it('begin at the first day something happened when everything is asked for', () => {
    expect(barsOf([busy('2026-12-22')], periodNamed('all', TODAY)).bars).toHaveLength(3);
    expect(barsOf([], periodNamed('all', TODAY)).bars).toHaveLength(1);
  });
});
