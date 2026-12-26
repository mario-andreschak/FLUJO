'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Box, IconButton, Popover, Stack, Typography } from '@mui/material';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { ItemRow, LongList, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerNow } from '@/frontend/services/serverClock';
import { clockText } from '@/frontend/utils/automationText';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { addCalendarDays, calendarDayKey, calendarDayOf, isSameCalendarDay, normalizeCalendarDay, planOfDay, type PlannedAutomation, type PlannedStart } from './dayCalendar';
import type { IsShown } from './mapGraph';
import MonthGrid from './MonthGrid';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { ShownRun } from '@/shared/types/plannedExecution';
import NextStart, { type Pause } from '../page/NextStart';
import RunRow from '../page/RunRow';
import RunSheet from '../page/RunSheet';
import type { PageNames } from '../page/useAutomationNames';
import { useRunNow } from '../page/useRunNow';
import { useRunsOfDay } from './useRunsOfDay';

const MINUTE = 60_000;

export interface DayPlanProps {
  map: AutomationMapResponse;
  /** As "2026-12-24". Missing for today. */
  chosenDay?: string;
  onDay: (day: string | null) => void;
  isShown: IsShown;
  filter: ReactNode;
  onOpen: (id: string) => void;
  entryOf: (id: string) => PlannedExecutionListEntry | undefined;
  names: PageNames;
  onPause: Pause;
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

function PlannedRow({ automation, time, isLeftOut = false, trailing, isPaused, onOpen, when, who }: {
  automation: PlannedAutomation;
  time?: string;
  isLeftOut?: boolean;
  trailing?: ReactNode;
  isPaused: boolean;
  onOpen: (id: string) => void;
  when?: string;
  /** Who does the work. */
  who?: string;
}) {
  const { t, formatList } = useI18n();
  const { id, name, after, onlyLooks } = automation;
  const isQuiet = isLeftOut || isPaused;
  const state = isLeftOut ? t('automations.run.leftOut') : isPaused ? t('automations.state.paused') : onlyLooks ? t('automations.plan.onlyLooks') : undefined;
  return (
    <ItemRow
      onSelect={() => onOpen(id)}
      leading={time && <Typography component="span" color={isQuiet ? 'textSecondary' : 'textPrimary'} sx={{ minWidth: 72, fontVariantNumeric: 'tabular-nums' }}>{time}</Typography>}
      primary={<Typography component="span" color={isQuiet ? 'textSecondary' : 'textPrimary'} sx={{ fontWeight: 600 }}>{name}</Typography>}
      secondary={[when, who, after.length ? t('automations.plan.then', { names: formatList(after) }) : undefined].filter(Boolean).join(' · ')}
      state={state && <Typography component="span" variant="body2" color="textSecondary">{state}</Typography>}
      trailing={trailing}
    />
  );
}

/** Everything about a run of the day, and trying the same work once more. */
function OpenRun({ id, record, at, names, onClose, onRan }: { id: string; record?: ShownRun; at: number; names: PageNames; onClose: () => void; onRan: () => void }) {
  const { run, notStarted } = useRunNow(id, onRan);
  return (
    <>
      {notStarted}
      <RunSheet record={record} at={at} names={names} onClose={onClose} onRunAgain={runId => { onClose(); void run(runId); }} />
    </>
  );
}

/** One run, or the last of so many on one day that they are one line. */
interface PastRun {
  key: string;
  id: string;
  record: ShownRun;
  before?: number;
}

/** A run that is not over yet. */
interface WorkingRun {
  key: string;
  id: string;
  since: string | undefined;
}

const startOf = (line: PastRun | WorkingRun) => ('record' in line ? line.record.firedAt : line.since ?? '');

const NOW = 'now';

/** One day: what ran and how it went, what is planned, what starts all the time, and what waits for something. */
export default function DayPlan({ map, chosenDay, onDay, isShown, filter, onOpen, entryOf, names, onPause, whenOf, whoOf }: DayPlanProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const now = useServerNow(MINUTE);
  const today = normalizeCalendarDay(now);
  const day = calendarDayOf(chosenDay) ?? today;
  const dayAt = day.getTime();
  const plan = useMemo(() => planOfDay(map, dayAt, now, isShown), [map, dayAt, now, isShown]);
  const isToday = isSameCalendarDay(day, today);
  const isAhead = !isToday && dayAt > now;
  const { runs, isFailed, read } = useRunsOfDay(dayAt, isAhead);
  const shown = useMemo(() => new Map(map.executions.filter(({ packageNames }) => isShown(packageNames)).map(({ executionId, name }) => [executionId, name])), [map, isShown]);
  const past = useMemo(() => [
    ...(isToday ? map.executions : []).filter(({ executionId, status }) => status.running && shown.has(executionId))
      .map(({ executionId: id, status }): WorkingRun => ({ key: `working ${id}`, id, since: status.runningSince })),
    ...(runs ?? []).filter(({ id }) => shown.has(id))
    .flatMap(({ id, count, runs: newest }): PastRun[] => count > newest.length
      ? [{ key: newest[0].runId, id, record: newest[0], before: count - 1 }]
      : newest.map(record => ({ key: record.runId, id, record }))),
  ].sort((a, b) => startOf(a).localeCompare(startOf(b))), [runs, shown, isToday, map]);
  const [openRun, setOpenRun] = useState<PastRun>();
  const lines: (PastRun | WorkingRun | PlannedStart | typeof NOW)[] = isToday && (past.length || plan.starts.length) ? [...past, NOW, ...plan.starts] : [...past, ...plan.starts];
  const row = { isPaused: map.paused, onOpen };
  /** Only the very next start can be skipped, and a pause ends where it stands. */
  const menuOf = ({ id, at, isLeftOut }: PlannedStart) => {
    const entry = entryOf(id);
    if (!entry || map.paused) return undefined;
    const start = entry.status.nextRun;
    return isLeftOut || (start && Date.parse(start) === at) ? <NextStart execution={entry.execution} start={start} onPause={onPause} /> : undefined;
  };

  return (
    <Stack spacing={3}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <DayPicker day={day} today={today} onDay={next => onDay(isSameCalendarDay(next, today) ? null : calendarDayKey(next))} />
        {filter}
      </Stack>
      <Section title={t(isToday ? 'automations.plan.today' : isAhead ? 'automations.plan.starts' : 'automations.plan.ran')}>
        {isFailed && (
          <Typography role="alert" variant="body2" color="error">
            {t('automations.run.notRead')} <QuietButton size="small" onClick={() => void read()}>{t('common.tryAgain')}</QuietButton>
          </Typography>
        )}
        {lines.length === 0 && (runs || isAhead) && <Typography color="textSecondary">{t(isAhead || isToday ? 'automations.plan.noStarts' : 'automations.plan.noRuns')}</Typography>}
        <LongList main key={dayAt} items={lines} itemKey={line => (line === NOW ? NOW : line.key)} atLeast={isToday ? past.length : 0}>
          {line => line === NOW ? (
            <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', px: 1, py: 0.5, color: 'primary.main', '&::after': { content: '""', flex: 1, borderTop: 1, borderColor: 'primary.main' } }}>
              <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>{t('automations.plan.now', { time: clockText(now, i18n) })}</Typography>
            </Stack>
          ) : 'record' in line ? (
            <RunRow name={shown.get(line.id)} record={line.record} before={line.before} at={now} names={names} onSelect={() => setOpenRun(line)} />
          ) : 'since' in line ? (
            <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
              <ItemRow
                onSelect={() => onOpen(line.id)}
                leading={<Typography component="span" color="textSecondary" sx={{ minWidth: 72, fontVariantNumeric: 'tabular-nums' }}>{line.since && clockText(line.since, i18n)}</Typography>}
                primary={<Typography component="span" sx={{ fontWeight: 600 }}>{shown.get(line.id)}</Typography>}
                secondary={whoOf(line.id)}
                state={<StatusLabel state="working" label={t('automations.state.working')} />}
              />
            </Box>
          ) : (
            <PlannedRow automation={line} time={clockText(line.at, i18n)} who={whoOf(line.id)} isLeftOut={line.isLeftOut} trailing={menuOf(line)} {...row} />
          )}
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
      {openRun && <OpenRun key={openRun.id} id={openRun.id} record={openRun.record} at={now} names={names} onClose={() => setOpenRun(undefined)} onRan={() => void read()} />}
    </Stack>
  );
}
