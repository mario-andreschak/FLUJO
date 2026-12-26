'use client';

import { useState } from 'react';
import { Autocomplete, MenuItem, Stack, Typography } from '@mui/material';
import { Field, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { statisticsService, type StatisticsArrayFilterKey, type StatisticsDashboardFilters } from '@/frontend/services/statistics';
import { STATISTICS_SORT_FIELDS, type StatisticsSort, type StatisticsSortField } from '@/shared/types/statistics';
import type { Period } from '../period';
import { useNumbers } from '../useNumbers';
import { useRowNames } from '../useRowNames';
import { CHOICE_FIELDS, CHOICES, ROWS_OF, THING_FIELDS } from './words';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

interface ThingFieldProps {
  label: string;
  values: readonly string[];
  /** The name of each thing there are numbers for, by its ID. */
  names: ReadonlyMap<string, string>;
  onChange: (values: string[]) => void;
}

/** Takes names of the list and IDs, also several with commas between them. */
function ThingField({ label, values, names, onChange }: ThingFieldProps) {
  const [typed, setTyped] = useState('');
  const idsOf = (text: string): string[] => {
    if (names.has(text) || values.includes(text)) return [text];
    const named = [...names].find(([, name]) => name.toLowerCase() === text.trim().toLowerCase());
    return named ? [named[0]] : text.split(',').map(item => item.trim()).filter(Boolean);
  };
  const choose = (chosen: readonly string[]) => {
    setTyped('');
    onChange([...new Set(chosen.flatMap(idsOf))]);
  };
  return (
    <Autocomplete
      multiple
      freeSolo
      filterSelectedOptions
      inputValue={typed}
      onInputChange={(_event, text) => setTyped(text)}
      onBlur={() => {
        if (typed.trim()) choose([...values, typed]);
      }}
      options={[...names.keys()]}
      value={[...values]}
      getOptionLabel={id => names.get(id) ?? id}
      onChange={(_event, chosen) => choose(chosen)}
      renderInput={params => <Field {...params} label={label} />}
    />
  );
}

const readAll = ({ from, to }: Period, signal: AbortSignal) => statisticsService.get({ range: { from, to } }, Object.values(ROWS_OF), signal);

function ThingFields({ period, filters, seesPeople, onChange }: Pick<FilterSheetProps, 'period' | 'filters' | 'seesPeople' | 'onChange'>) {
  const { t } = useI18n();
  const namesOf = useRowNames();
  const rankings = useNumbers(period, readAll).shown?.answer.rankings;
  return THING_FIELDS.filter(field => field !== 'personIds' || seesPeople).map((field) => {
    const kind = ROWS_OF[field];
    return (
      <ThingField
        key={field}
        label={t(`usage.field.${field}`)}
        values={filters[field] ?? []}
        names={kind && rankings ? namesOf(kind, rankings[kind]) : NO_NAMES}
        onChange={values => onChange(field, values)}
      />
    );
  });
}

export interface FilterSheetProps {
  open: boolean;
  /** Whether there are several people, and this one may see who used how much. */
  seesPeople: boolean;
  period: Period;
  filters: Omit<StatisticsDashboardFilters, 'range'>;
  onChange: (field: StatisticsArrayFilterKey, values: readonly string[]) => void;
  onSort: (sort: StatisticsSort) => void;
  onClose: () => void;
}

/** Everything the numbers can be limited to. Each choice counts at once. */
export default function FilterSheet({ open, seesPeople, period, filters, onChange, onSort, onClose }: FilterSheetProps) {
  const { t } = useI18n();
  const sort = filters.sort ?? { field: 'activity', direction: 'desc' };
  return (
    <Sheet open={open} title={t('usage.filter')} onClose={onClose}>
      <Stack spacing={2.5}>
        {CHOICE_FIELDS.map((field) => {
          const words = new Map<string, string>(CHOICES[field].map(([value, word]) => [value, t(word)]));
          return (
            <Field
              key={field}
              select
              label={t(`usage.field.${field}`)}
              value={filters[field] ?? []}
              onChange={({ target }) => onChange(field, [target.value].flat())}
              slotProps={{ select: { multiple: true, displayEmpty: true, renderValue: chosen => (chosen as string[]).map(value => words.get(value) ?? value).join(', ') || t('usage.filter.any') } }}
            >
              {[...words].map(([value, word]) => <MenuItem key={value} value={value}>{word}</MenuItem>)}
            </Field>
          );
        })}
        <Field select label={t('usage.sort')} value={sort.field} onChange={({ target }) => onSort({ ...sort, field: target.value as StatisticsSortField })}>
          {STATISTICS_SORT_FIELDS.map(field => <MenuItem key={field} value={field}>{t(`usage.sort.${field}`)}</MenuItem>)}
        </Field>
        <Field select label={t('usage.sort.direction')} value={sort.direction} onChange={({ target }) => onSort({ ...sort, direction: target.value === 'asc' ? 'asc' : 'desc' })}>
          <MenuItem value="desc">{t('usage.sort.desc')}</MenuItem>
          <MenuItem value="asc">{t('usage.sort.asc')}</MenuItem>
        </Field>
        <div>
          <Typography component="h3" variant="h3">{t('usage.filter.things')}</Typography>
          <Typography variant="body2" color="textSecondary">{t('usage.filter.thingsHelp')}</Typography>
        </div>
        <ThingFields period={period} filters={filters} seesPeople={seesPeople} onChange={onChange} />
      </Stack>
    </Sheet>
  );
}
