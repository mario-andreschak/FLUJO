'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Box, ButtonBase, Tooltip, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { BarStep, UsageBar } from './period';
import { useUsageWords } from './useUsageWords';

const LABELS = 7;
const STEPS: Partial<Record<string, (index: number, last: number) => number>> = {
  ArrowLeft: index => Math.max(index - 1, 0),
  ArrowRight: (index, last) => Math.min(index + 1, last),
  Home: () => 0,
  End: (_index, last) => last,
};

export interface UsageChartProps {
  label: string;
  bars: readonly UsageBar[];
  step: BarStep;
  today: string;
  valueOf: (bar: UsageBar) => number;
  /** What a bar stands for, as a sentence. The highest one also stands above the chart. */
  describe: (bar: UsageBar) => string;
  /** Shows only the days of this bar. */
  hrefOf: (bar: UsageBar) => string;
}

/** One bar per day, week or month. The arrow keys go from bar to bar, and a bar leads to its days. */
export default function UsageChart({ label, bars, step, today, valueOf, describe, hrefOf }: UsageChartProps) {
  const { t } = useI18n();
  const { day, days } = useUsageWords();
  const list = useRef<HTMLUListElement>(null);
  const [reached, setReached] = useState<number>();
  const current = Math.min(reached ?? bars.length - 1, bars.length - 1);
  const highestBar = bars.reduce((one, other) => (valueOf(other) > valueOf(one) ? other : one));
  const highest = Math.max(valueOf(highestBar), 1);
  const every = Math.ceil(bars.length / LABELS);

  const nameOf = (bar: UsageBar) => {
    if (step === 'month') return day(bar.from, { month: 'short', year: '2-digit' });
    if (step === 'week' || bars.length > LABELS) return day(bar.from, { day: 'numeric', month: 'short' });
    return bar.to === today ? t('usage.chart.today') : day(bar.from, { weekday: 'short' });
  };
  const move = (event: KeyboardEvent) => {
    const next = STEPS[event.key]?.(current, bars.length - 1);
    if (next === undefined) return;
    event.preventDefault();
    setReached(next);
    list.current?.querySelectorAll('a')[next]?.focus();
  };

  return (
    <Box>
      <Typography variant="body2" color="textSecondary" sx={{ px: { xs: 0, sm: 1 }, pb: 0.25, borderBottom: 1, borderColor: 'divider' }}>
        {t('usage.chart.highest', { value: describe(highestBar) })}
      </Typography>
      <Box
        component="ul"
        ref={list}
        aria-label={label}
        onKeyDown={move}
        sx={{ listStyle: 'none', m: 0, p: 0, px: { xs: 0, sm: 1 }, height: 150, display: 'flex', borderBottom: 1, borderColor: 'text.secondary' }}
      >
        {bars.map((bar, index) => {
          const value = valueOf(bar);
          const text = `${days(bar.from, bar.to)}: ${describe(bar)}`;
          return (
            <Box component="li" key={bar.from} sx={{ flex: '1 1 0', minWidth: 0, height: '100%' }}>
              <Tooltip title={text}>
                <ButtonBase
                  component={Link}
                  href={hrefOf(bar)}
                  scroll={false}
                  tabIndex={index === current ? 0 : -1}
                  onFocus={() => setReached(index)}
                  sx={{
                    width: '100%', height: '100%', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', borderRadius: 0.5,
                    '&:hover': { bgcolor: 'action.hover' },
                  }}
                >
                  <Box
                    aria-hidden="true"
                    sx={{
                      width: 'min(28px, 60%)',
                      height: `${(value / highest) * 100}%`,
                      minHeight: value > 0 ? 2 : 0,
                      bgcolor: 'primary.main',
                      opacity: 0.75,
                      borderRadius: '3px 3px 0 0',
                      '@media (forced-colors: active)': { bgcolor: 'CanvasText' },
                    }}
                  />
                </ButtonBase>
              </Tooltip>
            </Box>
          );
        })}
      </Box>
      <Box aria-hidden="true" sx={{ display: 'grid', gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))`, px: { xs: 0, sm: 1 }, mt: 0.75 }}>
        {bars.map((bar, index) => ({ bar, index })).filter(({ index }) => index % every === 0 && index + every <= bars.length).map(({ bar, index }) => (
          <Typography
            key={bar.from}
            variant="body2"
            color="textSecondary"
            sx={{ gridColumn: `${index + 1} / span ${every}`, textAlign: every === 1 ? 'center' : 'left', whiteSpace: 'nowrap' }}
          >
            {nameOf(bar)}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}
