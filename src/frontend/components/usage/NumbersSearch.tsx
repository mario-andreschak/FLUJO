import { SearchField } from '@/frontend/components/ui';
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
  if (!search && !tables.some(({ rows, nextCursor }) => nextCursor || rows.length > MANY)) return null;
  // Each table says what it has found.
  return <SearchField search={search} found={undefined} onSearch={onSearch} sx={{ mt: 1.5, width: '100%', maxWidth: 320 }} />;
}
