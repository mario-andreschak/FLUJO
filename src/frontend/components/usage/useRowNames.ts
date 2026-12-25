import { useI18n } from '@/frontend/contexts/I18nContext';
import { STATISTICS_THIS_MACHINE, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { distinctNames } from '@/utils/shared/distinctNames';

type Row = Pick<StatisticsRankingRow, 'id' | 'name'>;

/** Rows only this page has words for, by their id. */
export function useOwnWords(): Partial<Record<StatisticsDimension, Record<string, string>>> {
  const { t } = useI18n();
  return {
    machines: { [STATISTICS_THIS_MACHINE]: t('usage.thisMachine') },
    providers: { fleet: t('aiModels.line.otherMachine'), a2a: t('models.outside.provider') },
  };
}

/** What rows are called, in tables and above them: each has a name that means only this one. */
export function useRowNames() {
  const ownWords = useOwnWords();
  const nameOf = (kind: StatisticsDimension, { id, name }: Row): string => ownWords[kind]?.[id] ?? (name || id);
  return (kind: StatisticsDimension, rows: readonly Row[]): Map<string, string> =>
    distinctNames(rows, row => nameOf(kind, row), [({ id }) => id.slice(-6), ({ id }) => id]);
}
