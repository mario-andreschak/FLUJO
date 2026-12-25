import SearchRounded from '@mui/icons-material/SearchRounded';
import { InputAdornment, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { NumbersPage } from './useOpenPages';

/** More rows than one looks through at a glance. */
const MANY = 10;

/** Finds rows by their name, also those on pages nobody has opened. */
export default function NumbersSearch({ search, tables, onSearch }: {
  search: string;
  /** What is searched. A few rows need no search. */
  tables: readonly NumbersPage[];
  onSearch: (text: string) => void;
}) {
  const { t } = useI18n();
  if (!search && !tables.some(({ rows, nextCursor }) => nextCursor || rows.length > MANY)) return null;
  return (
    <TextField
      size="small"
      type="search"
      value={search}
      placeholder={t('ui.list.search')}
      onChange={event => onSearch(event.target.value)}
      slotProps={{
        htmlInput: { 'aria-label': t('ui.list.search') },
        input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
      }}
      sx={{ width: '100%', maxWidth: 320 }}
    />
  );
}
