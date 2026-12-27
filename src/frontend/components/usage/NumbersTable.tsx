'use client';

import type { MouseEvent } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Box, Link as TextLink, Table, TableBody, TableCell, TableHead, TableRow, TableSortLabel, Typography,
} from '@mui/material';
import { Found, QuietButton } from '@/frontend/components/ui';
import { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import type { StatisticsDimension, StatisticsRankingRow, StatisticsSort, StatisticsSortField } from '@/shared/types/statistics';
import { ReadingBar } from './Reading';
import { useKeptPlace, useReturnTo } from './useKeptPlace';
import { useNumbers } from './useNumbers';
import { useNumbersColumns, type NumbersColumn, type NumbersColumnName } from './useNumbersColumns';
import { useOpenPages, type NumbersPage } from './useOpenPages';
import { useOwnWords, useRowNames } from './useRowNames';
import { useUsageWords } from './useUsageWords';

/** Too narrow for its columns: every row becomes a small block with the name of each number before it. */
const narrowerThan = (columns: number) => `@container (max-width: ${180 + columns * 120}px)`;

/** Between two letters a person writes. */
const WRITING_PAUSE_MS = 250;

interface WantedPage { cursor?: string; search?: string[] }

export interface NumbersTableProps extends NumbersPage {
  /** What the rows are. */
  kind: StatisticsDimension;
  label: string;
  /** Heads the column with the names. */
  nameLabel: string;
  columns: readonly NumbersColumnName[];
  /** Without it the names lead nowhere. */
  hrefOf?: (row: StatisticsRankingRow) => string;
  /** More rows of the same question. Give the table a `key` for each question, so rows of another one never stay. */
  read: (page: WantedPage, signal?: AbortSignal) => Promise<NumbersPage>;
  /** Shows only the rows with these words in their name. */
  search?: string;
  sort?: StatisticsSort;
  onSort?: (sort: StatisticsSort) => void;
}

/** The best rows of a question, or those a search finds among all of them. */
export default function NumbersTable({ search = '', ...table }: NumbersTableProps) {
  const written = useDebouncedValue(search.trim(), WRITING_PAUSE_MS);
  const words = search.trim() && written;
  return words ? <FoundRows words={words} {...table} /> : <Rows {...table} />;
}

function FoundRows({ words, ...table }: { words: string } & Omit<NumbersTableProps, 'search'>) {
  const ownWords = useOwnWords()[table.kind] ?? {};
  const alsoCalled = Object.keys(ownWords).filter(id => ownWords[id].toLowerCase().includes(words.toLowerCase()));
  const search = [words, ...alsoCalled];
  const { shown, isWaiting, failure, again } = useNumbers(search, (wanted, signal) => table.read({ search: wanted }, signal));
  return (
    <div aria-busy={isWaiting}>
      <ReadingBar isReading={isWaiting} />
      <Found search={words} where={table.label} count={isWaiting || failure ? undefined : shown?.answer.rows.length} />
      {Boolean(failure) && <MayBeOld failure={failure} onTryAgain={again} />}
      {shown && (
        <Rows
          key={shown.question.join('\n')}
          {...table}
          {...shown.answer}
          empty="usage.table.notFound"
          read={page => table.read({ ...page, search: shown.question })}
        />
      )}
    </div>
  );
}

function Rows({
  kind, label, nameLabel, columns: wanted, hrefOf, rows, nextCursor, read, sort, onSort, empty = 'usage.table.empty',
}: Omit<NumbersTableProps, 'search'> & { empty?: 'usage.table.empty' | 'usage.table.notFound' }) {
  const { t } = useI18n();
  const { nothing } = useUsageWords();
  const all: Record<NumbersColumnName, NumbersColumn> = useNumbersColumns();
  const page = usePathname();
  const place = useKeptPlace(kind);
  const { rows: shown, pages, hasMore, hasFailed, isReading, showMore } = useOpenPages({ rows, nextCursor }, cursor => read({ cursor }), place.pages);
  const table = useReturnTo(place.kept, !isReading);
  const names = useRowNames()(kind, shown);
  // A column that says nothing about any row only makes people look for what is missing.
  const emptyWords = new Set([nothing, t('usage.notReported')]);
  const columns = wanted.filter(name => shown.some(row => !emptyWords.has(all[name].text(row))));
  const headOf = (field: StatisticsSortField | undefined, text: string) => {
    if (!field || !onSort) return text;
    const isSorted = sort?.field === field;
    const direction = isSorted ? sort.direction : 'desc';
    return (
      <TableSortLabel sx={{ verticalAlign: 'top' }} active={isSorted} direction={direction} onClick={() => onSort({ field, direction: isSorted && direction === 'desc' ? 'asc' : 'desc' })}>
        {text}
      </TableSortLabel>
    );
  };

  if (shown.length === 0) return <Typography color="textSecondary" sx={{ py: 2 }}>{t(empty)}</Typography>;
  return (
    <Box sx={{ containerType: 'inline-size' }}>
      <Table
        ref={table}
        aria-label={label}
        role="table"
        sx={{
          '& td, & th': { px: 1, py: 1.125, fontVariantNumeric: 'tabular-nums' },
          '& td': { whiteSpace: 'nowrap' },
          '& tbody th': { fontWeight: 'fontWeightRegular', color: 'text.primary', overflowWrap: 'anywhere' },
          [narrowerThan(columns.length)]: {
            '&, & tbody': { display: 'block' },
            '& thead': { display: 'none' },
            '& tr': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', columnGap: 2, rowGap: 0.75, py: 1.5, borderBottom: 1, borderColor: 'divider' },
            '& td, & th': { p: 0, border: 0, textAlign: 'left', whiteSpace: 'normal', overflowWrap: 'anywhere' },
            '& tbody th': { gridColumn: '1 / -1', fontWeight: 570 },
            '& td::before': { content: 'attr(data-label)', display: 'block', typography: 'body2', color: 'text.secondary' },
          },
        }}
      >
        <TableHead role="rowgroup">
          <TableRow role="row">
            <TableCell role="columnheader">{nameLabel}</TableCell>
            {columns.map((name) => (
              <TableCell key={name} role="columnheader" align="right" sortDirection={sort && sort.field === all[name].sort ? sort.direction : false}>
                {headOf(all[name].sort, all[name].label)}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody role="rowgroup">
          {shown.map((row) => {
            const href = hrefOf?.(row);
            return (
              <TableRow key={row.id} role="row">
                <TableCell component="th" scope="row" role="rowheader">
                  {href ? <TextLink
                    component={Link}
                    href={href}
                    scroll={href.split('?')[0] !== page}
                    data-row={row.id}
                    onClick={({ currentTarget }: MouseEvent<HTMLElement>) => place.keep(row.id, pages, currentTarget.getBoundingClientRect().top)}
                    color="inherit"
                    underline="hover"
                    sx={{ display: 'inline-block', minWidth: 140, py: 0.25 }}
                  >
                    {names.get(row.id)}
                  </TextLink> : names.get(row.id)}
                </TableCell>
                {columns.map((name) => (
                  <TableCell key={name} role="cell" align="right" data-label={all[name].label}>{all[name].text(row)}</TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {hasMore ? (
        <Box sx={{ mt: 1 }}>
          <QuietButton onClick={showMore} loading={isReading}>{t('usage.table.more')}</QuietButton>
          {hasFailed ? <Typography component="span" role="alert" variant="body2" color="error" sx={{ ml: 1 }}>{t('usage.failed')}</Typography> : null}
        </Box>
      ) : null}
    </Box>
  );
}
