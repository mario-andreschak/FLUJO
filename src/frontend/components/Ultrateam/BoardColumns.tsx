'use client';

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';

export const BOARD_COLUMNS = ['todo', 'doing', 'review', 'done'] as const;
export type BoardColumn = typeof BOARD_COLUMNS[number];

const SIDE_BY_SIDE = '@container (min-width: 720px)';

/** A board: four columns where there is room, one below the other beside a list or on a phone, then without the empty ones. */
export default function BoardColumns<Item>({ items, countOf, children }: {
  items: (column: BoardColumn) => readonly Item[];
  /** When there are more than are shown. */
  countOf?: (column: BoardColumn) => number;
  children: (item: Item) => ReactNode;
}) {
  const { t, formatNumber } = useI18n();
  return (
    <Box sx={{ containerType: 'inline-size' }}>
      <Box sx={{ display: 'grid', gap: 2, [SIDE_BY_SIDE]: { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' } }}>
        {BOARD_COLUMNS.map((column) => {
          const shown = items(column);
          const count = countOf?.(column) ?? shown.length;
          return (
            <Box key={column} role="group" aria-label={t(`ultrateam.column.${column}`)} sx={{ minWidth: 0, display: count === 0 ? 'none' : 'block', [SIDE_BY_SIDE]: { display: 'block' } }}>
              <Typography component="h3" variant="body2" color="textSecondary" sx={{ fontWeight: 570 }}>{t('machines.has.count', { kind: t(`ultrateam.column.${column}`), count: formatNumber(count) })}</Typography>
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>{shown.map(children)}</Box>
              {count > shown.length && <Typography variant="body2" color="textSecondary">{t('ultrateam.fleet.more', { count: formatNumber(count - shown.length) })}</Typography>}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
