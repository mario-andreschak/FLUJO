'use client';

import { MenuItem, Stack, Typography } from '@mui/material';
import { Field, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import type { StatisticsArrayFilterKey, StatisticsDashboardFilters } from '@/frontend/services/statistics';
import { STATISTICS_SORT_FIELDS, type StatisticsSort, type StatisticsSortField } from '@/shared/types/statistics';
import { CHOICE_FIELDS, CHOICES, ID_FIELDS } from './words';

function IdField({ label, values, onChange }: { label: string; values: readonly string[]; onChange: (values: string[]) => void }) {
  const [draft, setDraft] = useStateFromProp(values.join(', '));
  const commit = () => {
    const wanted = [...new Set(draft.split(',').map(item => item.trim()).filter(Boolean))];
    if (wanted.join() !== values.join()) onChange(wanted);
  };
  return (
    <Field
      label={label}
      value={draft}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
      }}
    />
  );
}

export interface FilterSheetProps {
  open: boolean;
  filters: Omit<StatisticsDashboardFilters, 'range'>;
  onChange: (field: StatisticsArrayFilterKey, values: readonly string[]) => void;
  onSort: (sort: StatisticsSort) => void;
  onClose: () => void;
}

/** Everything the numbers can be limited to. Each choice counts at once. */
export default function FilterSheet({ open, filters, onChange, onSort, onClose }: FilterSheetProps) {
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
          <Typography component="h3" variant="h3">{t('usage.filter.ids')}</Typography>
          <Typography variant="body2" color="textSecondary">{t('usage.filter.idsHelp')}</Typography>
        </div>
        {ID_FIELDS.map(field => (
          <IdField key={field} label={t(`usage.field.${field}`)} values={filters[field] ?? []} onChange={values => onChange(field, values)} />
        ))}
      </Stack>
    </Sheet>
  );
}
