import { useI18n } from '@/frontend/contexts/I18nContext';
import { STATISTICS_THIS_MACHINE, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { distinctNames } from '@/utils/shared/distinctNames';

type Row = Pick<StatisticsRankingRow, 'id' | 'name'>;

/** What rows are called, in tables and above them: each has a name that means only this one. */
export function useRowNames() {
  const { t } = useI18n();
  const nameOf = (kind: StatisticsDimension, { id, name }: Row): string => {
    if (kind === 'machines' && id === STATISTICS_THIS_MACHINE) return t('usage.thisMachine');
    if (kind === 'providers' && id === 'fleet') return t('aiModels.line.otherMachine');
    if (kind === 'providers' && id === 'a2a') return t('models.outside.provider');
    return name || id;
  };
  return (kind: StatisticsDimension, rows: readonly Row[]): Map<string, string> =>
    distinctNames(rows, row => nameOf(kind, row), [({ id }) => id.slice(-6), ({ id }) => id]);
}
