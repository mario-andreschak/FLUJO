import { useI18n } from '@/frontend/contexts/I18nContext';
import { STATISTICS_THIS_MACHINE, STATISTICS_WITHOUT_AGENT, STATISTICS_WORKSPACE_OWNER, type StatisticsDimension, type StatisticsRankingRow } from '@/shared/types/statistics';
import { distinctNames } from '@/utils/shared/distinctNames';

type Row = Pick<StatisticsRankingRow, 'id' | 'name' | 'since' | 'isGone'>;

/** Rows only this page has words for, by their id. */
export function useOwnWords(): Partial<Record<StatisticsDimension, Record<string, string>>> {
  const { t } = useI18n();
  return {
    flows: { [STATISTICS_WITHOUT_AGENT]: t('chat.list.group.noAgent') },
    machines: { [STATISTICS_THIS_MACHINE]: t('usage.thisMachine') },
    people: { [STATISTICS_WORKSPACE_OWNER]: t('usage.nobodySignedIn') },
    providers: { fleet: t('aiModels.line.otherMachine'), a2a: t('models.outside.provider') },
  };
}

/** What rows are called, in tables and above them: each has a name that means only this one. */
export function useRowNames() {
  const { t, formatDay } = useI18n();
  const ownWords = useOwnWords();
  const goneWords: Partial<Record<StatisticsDimension, string>> = {
    flows: t('usage.gone.flows'), personas: t('usage.gone.personas'), plannedExecutions: t('usage.gone.plannedExecutions'), people: t('usage.gone.people'),
  };
  const nameOf = (kind: StatisticsDimension, { id, name, since, isGone }: Row): string => {
    if (ownWords[kind]?.[id]) return ownWords[kind][id];
    if (name) return isGone ? t('usage.gone', { name }) : name;
    return since ? t('usage.versionOf', { date: formatDay(`${since}T12:00:00Z`, { timeZone: 'UTC' }) }) : goneWords[kind] ?? id;
  };
  return (kind: StatisticsDimension, rows: readonly Row[]): Map<string, string> =>
    distinctNames(rows, row => nameOf(kind, row), [({ id }) => id.slice(-6), ({ id }) => id]);
}
