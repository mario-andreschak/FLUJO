'use client';

import { Chip, Stack } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StatisticsArrayFilterKey } from '@/frontend/services/statistics';
import type { StatisticsAggregateResponse, StatisticsFilters } from '@/shared/types/statistics';
import { CHOICES, FILTER_FIELDS, type ChoiceField } from './words';

const ROWS_OF = {
  flowIds: 'flows', plannedExecutionIds: 'plannedExecutions', modelIds: 'models', providerIds: 'providers', credentialIds: 'credentials',
  nodeIds: 'nodes', toolIds: 'tools', subflowIds: 'subflows', revisionIds: 'revisions', appIds: 'apps', machineIds: 'machines',
} as const satisfies Partial<Record<StatisticsArrayFilterKey, keyof StatisticsAggregateResponse['rankings']>>;

const isChoice = (field: StatisticsArrayFilterKey): field is ChoiceField => field in CHOICES;
const hasRows = (field: StatisticsArrayFilterKey): field is keyof typeof ROWS_OF => field in ROWS_OF;

export interface ActiveFiltersProps {
  filters: StatisticsFilters;
  answer?: StatisticsAggregateResponse;
  onChange: (field: StatisticsArrayFilterKey, values: readonly string[]) => void;
  onClear: () => void;
}

/** What the numbers are limited to. Taking one away widens them again. */
export default function ActiveFilters({ filters, answer, onChange, onClear }: ActiveFiltersProps) {
  const { t } = useI18n();
  const nameOf = (field: StatisticsArrayFilterKey, value: string) => {
    if (isChoice(field)) {
      const word = CHOICES[field].find(([known]) => known === value)?.[1];
      return word ? t(word) : value;
    }
    return (hasRows(field) && answer?.rankings[ROWS_OF[field]].find(({ id }) => id === value)?.name) || value;
  };
  const active = FILTER_FIELDS.flatMap(field => (filters[field] ?? []).map(value => ({ field, value })));
  if (active.length === 0) return null;
  return (
    <Stack component="ul" direction="row" aria-label={t('usage.filter.active')} sx={{ listStyle: 'none', m: 0, p: 0, flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      {active.map(({ field, value }) => {
        const text = `${t(`usage.field.${field}`)}: ${nameOf(field, value)}`;
        return (
          <li key={`${field}:${value}`}>
            <Chip
              label={text}
              onDelete={() => onChange(field, (filters[field] ?? []).filter(item => item !== value))}
              sx={{ maxWidth: '100%', height: 'auto', '& .MuiChip-label': { py: 0.5, whiteSpace: 'normal', overflowWrap: 'anywhere' } }}
            />
          </li>
        );
      })}
      <li><QuietButton size="small" onClick={onClear}>{t('usage.filter.clear')}</QuietButton></li>
    </Stack>
  );
}
