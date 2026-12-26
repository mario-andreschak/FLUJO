'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Box, IconButton, Popover, Stack, Typography } from '@mui/material';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { ItemRow, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerNow } from '@/frontend/services/serverClock';
import { clockText } from '@/frontend/utils/automationText';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { addCalendarDays, calendarDayKey, calendarDayOf, isSameCalendarDay, normalizeCalendarDay, planOfDay, type PlannedAutomation, type PlannedStart } from './dayCalendar';
import type { IsShown } from './mapGraph';
import MonthGrid from './MonthGrid';

const MINUTE = 60_000;

export interface DayPlanProps {
  map: AutomationMapResponse;
  /** As "2026-12-24". Missing for today. */
  chosenDay?: string;
  onDay: (day: string | null) => void;
  isShown: IsShown;
  filter: ReactNode;
  onOpen: (id: string) => void;
  whenOf: (id: string) => string | undefined;
  whoOf: (id: string) => string | undefined;
}

function DayPicker({ day, today, onDay }: { day: Date; today: Date; onDay: (day: Date) => void }) {
  const { t, formatDate } = useI18n();
  const [month, setMonth] = useState<HTMLElement | null>(null);
  return (
    <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: 'wrap', alignItems: 'center', mr: 'auto' }}>
      <IconButton aria-label={t('automations.plan.previousDay')} onClick={() => onDay(addCalendarDays(day, -1))}><ChevronLeftRounded /></IconButton>
      <IconButton aria-label={t('automations.plan.nextDay')} onClick={() => onDay(addCalendarDays(day, 1))}><ChevronRightRounded /></IconButton>
      <QuietButton
        aria-haspopup="dialog"
        aria-expanded={month !== null}
        endIcon={<ExpandMoreRounded />}
        onClick={event => setMonth(event.currentTarget)}
        sx={{ typography: 'h3', textAlign: 'left' }}
      >
        <span aria-live="polite">{formatDate(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </QuietButton>
      {!isSameCalendarDay(day, today) && <QuietButton onClick={() => onDay(today)}>{t('automations.plan.today')}</QuietButton>}
      <Popover open={month !== null} anchorEl={month} onClose={() => setMonth(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}>
        <Box role="dialog" aria-label={t('automations.plan.chooseDay')} sx={{ p: 2 }}>
          <MonthGrid selectedDate={day} today={today} onSelectDate={next => { setMonth(null); onDay(next); }} />
        </Box>
      </Popover>
    </Stack>
  );
}

function PlannedRow({ automation, time, isPast, isPaused, onOpen, when, who }: {
  automation: PlannedAutomation;
  time?: string;
  isPast?: boolean;
  isPaused: boolean;
  onOpen: (id: string) => void;
  when?: string;
  /** Who does the work. */
  who?: string;
}) {
  const { t, formatList } = useI18n();
  const { id, name, after, onlyLooks, isOff } = automation;
  const state = isOff ? t('automations.state.off') : isPaused ? t('automations.state.paused') : onlyLooks ? t('automations.plan.onlyLooks') : undefined;
  return (
    <ItemRow
      onSelect={() => onOpen(id)}
      leading={time && <Typography component="span" color={isPast ? 'textSecondary' : 'textPrimary'} sx={{ minWidth: 72, fontVariantNumeric: 'tabular-nums' }}>{time}</Typography>}
      primary={<Typography component="span" color={isOff || isPast ? 'textSecondary' : 'textPrimary'} sx={{ fontWeight: 600 }}>{name}</Typography>}
      secondary={[when, who, after.length ? t('automations.plan.then', { names: formatList(after) }) : undefined].filter(Boolean).join(' · ')}
      state={state && <Typography component="span" variant="body2" color="textSecondary">{state}</Typography>}
    />
  );
}

const NOW = 'now';

/** One day: what starts when, what starts all the time, and what waits for something. */
export default function DayPlan({ map, chosenDay, onDay, isShown, filter, onOpen, whenOf, whoOf }: DayPlanProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const now = useServerNow(MINUTE);
  const today = normalizeCalendarDay(now);
  const day = calendarDayOf(chosenDay) ?? today;
  const dayAt = day.getTime();
  const plan = useMemo(() => planOfDay(map, dayAt, isShown), [map, dayAt, isShown]);
  const isToday = isSameCalendarDay(day, today);
  const passed = plan.starts.filter(({ at }) => at < now).length;
  const lines: (PlannedStart | typeof NOW)[] = isToday && plan.starts.length ? [...plan.starts.slice(0, passed), NOW, ...plan.starts.slice(passed)] : plan.starts;
  const row = { isPaused: map.paused, onOpen };

  return (
    <Stack spacing={3}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <DayPicker day={day} today={today} onDay={next => onDay(isSameCalendarDay(next, today) ? null : calendarDayKey(next))} />
        {filter}
      </Stack>
      <Section title={t('automations.plan.starts')}>
        {plan.starts.length === 0 && <Typography color="textSecondary">{t('automations.plan.noStarts')}</Typography>}
        <LongList main key={dayAt} items={lines} itemKey={line => (line === NOW ? NOW : line.key)} atLeast={isToday ? passed : 0}>
          {line => line === NOW ? (
            <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', px: 1, py: 0.5, color: 'primary.main', '&::after': { content: '""', flex: 1, borderTop: 1, borderColor: 'primary.main' } }}>
              <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>{t('automations.plan.now', { time: clockText(now, i18n) })}</Typography>
            </Stack>
          ) : <PlannedRow automation={line} time={clockText(line.at, i18n)} who={whoOf(line.id)} isPast={line.at < now} {...row} />}
        </LongList>
      </Section>
      {plan.often.length > 0 && (
        <Section title={t('automations.plan.often')}>
          <LongList main items={plan.often} itemKey={({ id }) => id}>{automation => <PlannedRow automation={automation} when={whenOf(automation.id)} who={whoOf(automation.id)} {...row} />}</LongList>
        </Section>
      )}
      {plan.waiting.length > 0 && (
        <Section title={t('automations.plan.waiting')}>
          <LongList main items={plan.waiting} itemKey={({ id }) => id}>{automation => <PlannedRow automation={automation} when={whenOf(automation.id)} who={whoOf(automation.id)} {...row} />}</LongList>
        </Section>
      )}
    </Stack>
  );
}
