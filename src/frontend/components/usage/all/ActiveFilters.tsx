'use client';

import { Chip, Stack } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StatisticsArrayFilterKey } from '@/frontend/services/statistics';
import type { StatisticsFilters, StatisticsRankings } from '@/shared/types/statistics';
import { useRowNames } from '../useRowNames';
import { CHOICES, FILTER_FIELDS, ROWS_OF, type ChoiceField } from './words';

const isChoice = (field: StatisticsArrayFilterKey): field is ChoiceField => field in CHOICES;

export interface ActiveFiltersProps {
  filters: StatisticsFilters;
  rankings?: StatisticsRankings;
  onChange: (field: StatisticsArrayFilterKey, values: readonly string[]) => void;
  onClear: () => void;
}

/** What the numbers are limited to. Taking one away widens them again. */
export default function ActiveFilters({ filters, rankings, onChange, onClear }: ActiveFiltersProps) {
  const { t } = useI18n();
  const namesOf = useRowNames();
  const nameOf = (field: StatisticsArrayFilterKey, value: string) => {
    if (isChoice(field)) {
      const word = CHOICES[field].find(([known]) => known === value)?.[1];
      return word ? t(word) : value;
    }
    const kind = ROWS_OF[field];
    return (kind && rankings && namesOf(kind, rankings[kind]).get(value)) ?? value;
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
