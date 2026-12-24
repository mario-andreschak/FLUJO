'use client';

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Box, ButtonBase, IconButton, Typography } from '@mui/material';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { weekdayName } from '@/frontend/utils/automationText';
import { addCalendarDays, buildMonthGrid, calendarDayKey, isSameCalendarDay, normalizeCalendarDay } from './dayCalendar';

const WEEK = { display: 'grid', gridTemplateColumns: 'repeat(7, 36px)', justifyItems: 'center' } as const;
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function shiftMonth(date: Date, amount: number): Date {
  const lastDay = new Date(date.getFullYear(), date.getMonth() + amount + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + amount, Math.min(date.getDate(), lastDay), 12);
}

function dayFor({ key, shiftKey }: KeyboardEvent, date: Date): Date | undefined {
  switch (key) {
    case 'ArrowLeft': return addCalendarDays(date, -1);
    case 'ArrowRight': return addCalendarDays(date, 1);
    case 'ArrowUp': return addCalendarDays(date, -7);
    case 'ArrowDown': return addCalendarDays(date, 7);
    case 'Home': return addCalendarDays(date, -date.getDay());
    case 'End': return addCalendarDays(date, 6 - date.getDay());
    case 'PageUp': return shiftMonth(date, shiftKey ? -12 : -1);
    case 'PageDown': return shiftMonth(date, shiftKey ? 12 : 1);
    default: return undefined;
  }
}

export interface MonthGridProps {
  selectedDate: Date;
  today: Date;
  onSelectDate: (date: Date) => void;
}

/** One month to choose a day from, with the arrow keys as well. */
export default function MonthGrid({ selectedDate, today, onSelectDate }: MonthGridProps) {
  const { t, ...words } = useI18n();
  const { formatDate } = words;
  const [reached, setReached] = useState(() => normalizeCalendarDay(selectedDate));
  const grid = useRef<HTMLDivElement>(null);
  const followFocus = useRef(true);
  const days = useMemo(() => buildMonthGrid(reached), [reached]);
  const reachedKey = calendarDayKey(reached);

  useLayoutEffect(() => {
    if (!followFocus.current) return;
    followFocus.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${reachedKey}"]`)?.focus();
  }, [reachedKey]);

  const month = formatDate(reached, { month: 'long', year: 'numeric' });
  return (
    <Box ref={grid}>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
        <Typography component="h2" variant="h3" aria-live="polite" sx={{ flex: 1, pl: 1 }}>{month}</Typography>
        <IconButton aria-label={t('automations.plan.previousMonth')} onClick={() => setReached(shiftMonth(reached, -1))}><ChevronLeftRounded /></IconButton>
        <IconButton aria-label={t('automations.plan.nextMonth')} onClick={() => setReached(shiftMonth(reached, 1))}><ChevronRightRounded /></IconButton>
      </Box>
      <Box role="grid" aria-label={month}>
        <Box role="row" sx={WEEK}>
          {WEEKDAYS.map(day => (
            <Typography key={day} role="columnheader" aria-label={weekdayName(day, words)} variant="body2" color="textSecondary">
              {formatDate(new Date(1970, 0, 4 + day), { weekday: 'narrow' })}
            </Typography>
          ))}
        </Box>
        {WEEKDAYS.slice(0, 6).map(week => (
          <Box key={week} role="row" sx={WEEK}>
            {days.slice(week * 7, week * 7 + 7).map(({ date, key, inMonth }) => {
              const isSelected = isSameCalendarDay(date, selectedDate);
              const isToday = isSameCalendarDay(date, today);
              return (
                <Box key={key} role="gridcell" aria-selected={isSelected}>
                  <ButtonBase
                    data-day={key}
                    tabIndex={key === reachedKey ? 0 : -1}
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={formatDate(date, { dateStyle: 'full' })}
                    onKeyDown={event => {
                      const next = event.altKey || event.ctrlKey || event.metaKey ? undefined : dayFor(event, date);
                      if (!next) return;
                      event.preventDefault();
                      followFocus.current = true;
                      setReached(next);
                    }}
                    onClick={() => onSelectDate(date)}
                    sx={{
                      width: 36,
                      height: 36,
                      borderRadius: 1,
                      typography: 'body2',
                      color: isSelected ? 'primary.contrastText' : inMonth ? 'text.primary' : 'text.secondary',
                      bgcolor: isSelected ? 'primary.main' : 'transparent',
                      fontWeight: isSelected || isToday ? 700 : undefined,
                      border: 1,
                      borderColor: isToday ? 'primary.main' : 'transparent',
                      '&:hover': { bgcolor: isSelected ? 'primary.main' : 'action.hover' },
                    }}
                  >
                    {date.getDate()}
                  </ButtonBase>
                </Box>
              );
            })}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
