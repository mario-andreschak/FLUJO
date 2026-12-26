'use client';

import type { ReactNode } from 'react';
import { Autocomplete, createFilterOptions, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Field from './Field';

export interface Pickable {
  id: string;
  name: string;
  about?: string;
  /** Why it does not work now. It can be picked all the same. */
  problem?: string;
}

interface PickFieldProps {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  /** In the order they are shown. Missing until they are known. */
  options: readonly Pickable[] | undefined;
  value: string | undefined;
  onPick: (id: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Something else to do instead of picking one, always last. */
  action?: { label: string; onSelect: () => void };
}

const ACTION = '\0action';
const found = createFilterOptions<Pickable>({ stringify: ({ name, about = '' }) => `${name}\n${about}` });

/** One of many: typing finds it, and what does not work says so. */
export default function PickField({ options, value, onPick, placeholder, disabled, action, ...field }: PickFieldProps) {
  const { t } = useI18n();
  return (
    <Autocomplete<Pickable>
      options={[...options ?? [], ...(action ? [{ id: ACTION, name: action.label }] : [])]}
      value={options?.find(({ id }) => id === value) ?? null}
      loading={!options}
      loadingText={t('common.loading')}
      noOptionsText={t('ui.list.nothingFound')}
      disabled={disabled}
      clearIcon={null}
      openOnFocus={false}
      getOptionKey={({ id }) => id}
      getOptionLabel={({ name }) => name}
      isOptionEqualToValue={(option, chosen) => option.id === chosen.id}
      filterOptions={(all, state) => [...found(all.filter(({ id }) => id !== ACTION), state), ...all.filter(({ id }) => id === ACTION)]}
      onChange={(_event, picked) => {
        if (picked?.id === ACTION) action?.onSelect();
        else if (picked) onPick(picked.id);
      }}
      renderOption={({ key, ...props }, { id, name, about, problem }) => (
        <li key={key} {...props}>
          <Typography component="div" color={id === ACTION ? 'primary' : undefined} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {name}
            {about && <Typography component="div" variant="body2" color="textSecondary">{about}</Typography>}
            {problem && <Typography component="div" variant="body2" color="warning.main">{problem}</Typography>}
          </Typography>
        </li>
      )}
      renderInput={params => <Field {...params} {...field} placeholder={placeholder} />}
    />
  );
}
