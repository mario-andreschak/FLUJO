"use client";

import { useState, useTransition } from 'react';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { InputAdornment, TextField, type TextFieldProps } from '@mui/material';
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
      <TextField
        size="small"
        type="search"
        value={isBehind ? typed : search}
        placeholder={t('ui.list.search')}
        onChange={({ target: { value } }) => {
          setTyped(value);
          follow(() => onSearch(value));
        }}
        slotProps={{
          htmlInput: { 'aria-label': t('ui.list.search') },
          input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
        }}
        sx={sx}
      />
      <Found search={search} count={found} />
    </ForOneself>
  );
}
