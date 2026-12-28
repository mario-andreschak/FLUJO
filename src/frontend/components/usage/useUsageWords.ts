import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StatisticsNumbers, StatisticsRankingRow, StatisticsUsageTotals } from '@/shared/types/statistics';
import type { Period } from './period';

const MINUTE_MS = 60_000;
const CENT = 0.01;
const DURATION_UNITS = [
  ['day', 24 * 60 * MINUTE_MS], ['hour', 60 * MINUTE_MS], ['minute', MINUTE_MS], ['second', 1_000],
] as const;
const SIZE_UNITS = [['gigabyte', 1e9], ['megabyte', 1e6], ['kilobyte', 1e3]] as const;

/** AI servers that sent no token counts did not use 0 tokens. */
export const isNotReported = (usage: StatisticsUsageTotals): boolean =>
  usage.totalTokens === 0 && (usage.unreportedCalls ?? 0) > 0;

const share = (part: number, whole: number): number | undefined => (whole > 0 ? part / whole : undefined);
/** Runs a person stopped, or that still go on, neither worked nor failed. */
export const workedShare = ({ successes, errors, capped }: StatisticsNumbers) => share(successes, successes + errors + capped);
export const workedCallsShare = ({ toolCalls, toolFailures }: StatisticsNumbers) => share(toolCalls - toolFailures, toolCalls);

/** Numbers and days in the words and the format of the person's language. */
export function useUsageWords() {
  const { t, formatDate, formatDay, formatNumber } = useI18n();
  const nothing = '–';
  const dollars = (usd: number) => formatNumber(usd, { style: 'currency', currency: 'USD', currencyDisplay: 'code' });
  const inUnit = (value: number, units: ReadonlyArray<readonly [string, number]>, smallest: string) => {
    const [unit, size] = units.find(([, size]) => value >= size) ?? [smallest, 1];
    const amount = value / size;
    return formatNumber(amount, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: amount < 10 && size > 1 ? 1 : 0 });
  };
  const day = (date: string) => formatDay(`${date}T00:00:00Z`, { timeZone: 'UTC' });
  // eslint-disable-next-line flujo/date-time-through-helper -- the bar of a whole month has no day
  const month = (date: string) => formatDate(`${date}T00:00:00Z`, { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const days = (from: string, to: string) => {
    return from === to ? day(from) : `${day(from)} – ${day(to)}`;
  };
  const words = {
    nothing,
    day,
    month,
    days,
    period: ({ name, from, to }: Period) => (name === 'days' ? days(from, to) : t(`usage.period.${name}`)),
    count: (value: number) => formatNumber(value),
    short: (value: number) => formatNumber(value, { notation: 'compact', maximumFractionDigits: 1 }),
    long: (value: number) => formatNumber(value, { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 }),
    share: (value: number | undefined) => (value === undefined ? nothing : formatNumber(value, {
      style: 'percent', maximumFractionDigits: value > 0.99 && value < 1 ? 1 : 0,
    })),
    duration: (milliseconds: number | undefined) => (milliseconds === undefined ? nothing : inUnit(milliseconds, DURATION_UNITS, 'millisecond')),
    size: (bytes: number) => inUnit(bytes, SIZE_UNITS, 'byte'),
    money: (usd: number) => (usd > 0 && usd < CENT ? t('usage.cost.below', { sum: dollars(CENT) }) : dollars(usd)),
    tokens: (usage: StatisticsUsageTotals) => (isNotReported(usage) ? t('usage.notReported') : words.short(usage.totalTokens)),
    cost: ({ billing, cost, paidBy }: Pick<StatisticsRankingRow, 'billing' | 'cost' | 'paidBy'>) => {
      if (billing === 'subscription') return paidBy ? t('usage.cost.planThere', { name: paidBy }) : t('usage.cost.plan');
      if (billing === 'local') return t('usage.cost.nothing');
      if (cost) return words.money(cost.usd);
      if (billing === 'api' && paidBy) return t('usage.cost.paidBy', { name: paidBy });
      return nothing;
    },
  };
  return words;
}
