'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Box, Link as TextLink, Table, TableBody, TableCell, TableHead, TableRow, TableSortLabel, Typography,
} from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StatisticsRankingRow, StatisticsSort, StatisticsSortField } from '@/shared/types/statistics';
import { useNumbersColumns, type NumbersColumn, type NumbersColumnName } from './useNumbersColumns';

/** Too narrow for its columns: every row becomes a small block with the name of each number before it. */
const narrowerThan = (columns: number) => `@container (max-width: ${180 + columns * 100}px)`;

export interface NumbersPage {
  rows: StatisticsRankingRow[];
  nextCursor?: string;
}

export interface NumbersTableProps extends NumbersPage {
  label: string;
  /** Heads the column with the names. */
  nameLabel: string;
  nameOf?: (row: StatisticsRankingRow) => string;
  columns: readonly NumbersColumnName[];
  hrefOf: (row: StatisticsRankingRow) => string;
  /** The rows after a cursor. Give the table a `key` for each question, so rows of another one never stay. */
  readMore: (cursor: string) => Promise<NumbersPage>;
  sort?: StatisticsSort;
  onSort?: (sort: StatisticsSort) => void;
}

export default function NumbersTable({
  label, nameLabel, nameOf = row => row.name || row.id, columns, hrefOf, rows, nextCursor, readMore, sort, onSort,
}: NumbersTableProps) {
  const { t } = useI18n();
  const all: Record<NumbersColumnName, NumbersColumn> = useNumbersColumns();
  const [more, setMore] = useState<NumbersPage>();
  const [state, setState] = useState<'reading' | 'failed'>();
  const first = new Set(rows.map(({ id }) => id));
  const shown = [...rows, ...(more?.rows ?? []).filter(({ id }) => !first.has(id))];
  const cursor = more ? more.nextCursor : nextCursor;

  const showMore = async () => {
    if (!cursor || state === 'reading') return;
    setState('reading');
    try {
      const next = await readMore(cursor);
      setMore(known => ({ ...next, rows: [...(known?.rows ?? []), ...next.rows] }));
      setState(undefined);
    } catch {
      setState('failed');
    }
  };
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

  if (shown.length === 0) return <Typography color="textSecondary" sx={{ py: 2 }}>{t('usage.table.empty')}</Typography>;
  return (
    <Box sx={{ containerType: 'inline-size' }}>
      <Table
        aria-label={label}
        role="table"
        sx={{
          '& td, & th': { px: 1, py: 1.125, fontVariantNumeric: 'tabular-nums' },
          '& tbody th': { fontWeight: 'fontWeightRegular', color: 'text.primary', overflowWrap: 'anywhere' },
          [narrowerThan(columns.length)]: {
            '&, & tbody': { display: 'block' },
            '& thead': { display: 'none' },
            '& tr': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', columnGap: 2, rowGap: 0.75, py: 1.5, borderBottom: 1, borderColor: 'divider' },
            '& td, & th': { p: 0, border: 0, textAlign: 'left', overflowWrap: 'anywhere' },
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
          {shown.map((row) => (
            <TableRow key={row.id} role="row">
              <TableCell component="th" scope="row" role="rowheader">
                <TextLink component={Link} href={hrefOf(row)} scroll={false} color="inherit" underline="hover" sx={{ display: 'inline-block', minWidth: 140, py: 0.25 }}>
                  {nameOf(row)}
                </TextLink>
              </TableCell>
              {columns.map((name) => (
                <TableCell key={name} role="cell" align="right" data-label={all[name].label}>{all[name].text(row)}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {cursor ? (
        <Box sx={{ mt: 1 }}>
          <QuietButton onClick={() => void showMore()} loading={state === 'reading'}>{t('usage.table.more')}</QuietButton>
          {state === 'failed' ? <Typography component="span" role="alert" variant="body2" color="error" sx={{ ml: 1 }}>{t('usage.failed')}</Typography> : null}
        </Box>
      ) : null}
    </Box>
  );
}
