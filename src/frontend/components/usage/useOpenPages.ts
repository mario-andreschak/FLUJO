import { useEffect, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { StatisticsRankingRow } from '@/shared/types/statistics';

export interface NumbersPage {
  rows: StatisticsRankingRow[];
  nextCursor?: string;
}

interface OpenPages extends NumbersPage {
  /** The rows of the first page these pages follow. */
  first: StatisticsRankingRow[];
  pages: number;
}

/**
 * The pages of a table a person has opened. When the first one brings new numbers, the others are read again and
 * all are replaced together, so a row that changed its place is never lost between two of them.
 */
export function useOpenPages({ rows, nextCursor }: NumbersPage, readMore: (cursor: string) => Promise<NumbersPage>, pagesAtFirst: number) {
  const [wanted, setWanted] = useState(pagesAtFirst);
  const [open, setOpen] = useState<OpenPages>();
  const [hasFailed, setHasFailed] = useState(false);
  const [round, setRound] = useState(0);
  const latest = useLatest({ open, readMore });

  useEffect(() => {
    if (wanted === 1) return undefined;
    let isOver = false;
    const read = async () => {
      const { open: known, readMore: readNow } = latest.current;
      let all: OpenPages = known?.first === rows ? known : { first: rows, pages: 1, rows, nextCursor };
      while (all.pages < wanted && all.nextCursor) {
        const next = await readNow(all.nextCursor);
        const shown = new Set(all.rows.map(({ id }) => id));
        all = { first: rows, pages: all.pages + 1, rows: [...all.rows, ...next.rows.filter(({ id }) => !shown.has(id))], nextCursor: next.nextCursor };
      }
      if (isOver) return;
      setOpen({ ...all, pages: wanted });
      setHasFailed(false);
    };
    read().catch(() => {
      if (!isOver) setHasFailed(true);
    });
    return () => {
      isOver = true;
    };
  }, [rows, nextCursor, wanted, round, latest]);

  const isMissing = (open?.pages ?? 1) < wanted;
  return {
    rows: open?.rows ?? rows,
    hasMore: Boolean(open ? open.nextCursor : nextCursor),
    pages: wanted,
    hasFailed,
    isReading: isMissing && !hasFailed,
    showMore: () => {
      setHasFailed(false);
      if (isMissing) setRound(count => count + 1);
      else setWanted(count => count + 1);
    },
  };
}
