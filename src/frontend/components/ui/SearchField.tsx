"use client";

import SearchRounded from '@mui/icons-material/SearchRounded';
import { InputAdornment, TextField, type TextFieldProps } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ForOneself } from '@/frontend/access/LookOnly';
import Found from './Found';

/** Looks for something in the list or table below it. */
export default function SearchField({ search, found, onSearch, sx }: {
  search: string;
  /** How much of the list is left. Missing while it is still looked for. */
  found: number | undefined;
  onSearch: (search: string) => void;
  sx?: TextFieldProps['sx'];
}) {
  const { t } = useI18n();
  return (
    <ForOneself>
      <TextField
        size="small"
        type="search"
        value={search}
        placeholder={t('ui.list.search')}
        onChange={(event) => onSearch(event.target.value)}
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
