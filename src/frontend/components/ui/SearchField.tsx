"use client";

import { useState, useTransition } from 'react';
import { type TextFieldProps } from '@mui/material';
import Field from './Field';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ForOneself } from '@/frontend/access/LookOnly';
import Found from './Found';

/** Looks for something in the list or table below it. A letter stands there at once, and the list follows when it can. */
export default function SearchField({ search, found, onSearch, sx }: {
  search: string;
  /** How much of the list is left. Missing while it is still looked for. */
  found: number | undefined;
  onSearch: (search: string) => void;
  sx?: TextFieldProps['sx'];
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState('');
  const [isBehind, follow] = useTransition();
  return (
    <ForOneself>
      <Field
        type="search"
        label={t('ui.list.search')}
        size="small"
        value={isBehind ? typed : search}
        onChange={({ target: { value } }) => {
          setTyped(value);
          follow(() => onSearch(value));
        }}
        sx={sx}
      />
      <Found search={search} count={found} />
    </ForOneself>
  );
}
