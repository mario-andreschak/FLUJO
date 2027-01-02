'use client';

import { useState } from 'react';
import { Box, Checkbox, FormControlLabel, ListItemText, MenuItem, Stack, Typography } from '@mui/material';
import { Field, Fold, QuietButton, Tick } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { plannedExecutionsService, type SchedulePreviewResult } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime, ownZoneIfNot, weekdayName } from '@/frontend/utils/automationText';
import { timeZoneName } from '@/frontend/utils/timeZones';
import { cronOf, evenSteps, rhythmOf, type DayOfMonth, type Nth, type Rhythm } from '@/utils/shared/cron';
import { dayIn, type Timetable } from '@/utils/shared/timetable';
import TimeZoneField from './TimeZoneField';

const HOW_OFTEN = ['once', 'day', 'weekday', 'week', 'otherWeek', 'month', 'year', 'hours', 'minutes', 'seconds', 'pattern'] as const;
type HowOftenKind = typeof HOW_OFTEN[number];

/** What only a timetable has. An app or a website that is asked again and again has a rhythm. */
const ONLY_TIMETABLE: readonly HowOftenKind[] = ['once', 'otherWeek'];

const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
const NTH: readonly Nth[] = [1, 2, 3, 4, 'last'];
const DAY_MS = 24 * 60 * 60_000;
const TYPING_MS = 300;

/** The same time of day in another rhythm. */
function changedTo(kind: Exclude<HowOftenKind, 'pattern'>, before: Rhythm | undefined, timezone?: string): Rhythm {
  const at = before && 'at' in before ? before.at : '09:00';
  const on = before?.every === 'week' ? before.on : [1];
  switch (kind) {
    case 'hours': return { every: kind, count: 1 };
    case 'minutes':
    case 'seconds': return { every: kind, count: 15 };
    case 'week':
    case 'otherWeek': return { every: 'week', on, at };
    case 'month': return { every: kind, on: 1, at };
    case 'year': return { every: kind, month: 1, day: 1, at };
    case 'once': return { every: kind, on: dayIn(new Date(serverNow() + DAY_MS), timezone), at };
    default: return { every: kind, at };
  }
}

interface HowOftenProps {
  timetable: Timetable;
  onChange: (next: Timetable) => void;
  catchUp?: boolean;
  /** For a timetable. */
  onCatchUpChange?: (catchUp: boolean) => void;
}

function NextStarts({ timetable }: { timetable: Timetable }) {
  const { cron, timezone, everyWeeks } = timetable;
  const i18n = useI18n();
  const { t } = i18n;
  const [attempt, setAttempt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, { at: number; result: SchedulePreviewResult }>>({});
  const asked = JSON.stringify([cron, timezone, everyWeeks, attempt]);
  useTimeout(() => {
    void plannedExecutionsService.previewSchedule(timetable)
      .then(result => setAnswers(known => ({ ...known, [asked]: { at: serverNow(), result } })));
  }, TYPING_MS, asked);
  const { result, at = 0 } = answers[asked] ?? {};
  return (
    <Typography role="status" variant="body2" color={result && !result.valid ? 'error' : 'textSecondary'} sx={{ overflowWrap: 'anywhere' }}>
      {!result && t('automations.start.checking')}
      {result?.valid && (result.nextRuns.length
        ? t('automations.state.next', { when: result.nextRuns.map(next => dayAndTime(next, at, i18n)).join(' · ') })
        : t(rhythmOf(cron)?.every === 'once' ? 'automations.pause.over' : 'automations.start.never'))}
      {result?.unavailable && <>{t('automations.start.notChecked')} <QuietButton size="small" onClick={() => setAttempt(attempt + 1)}>{t('common.tryAgain')}</QuietButton></>}
      {result && !result.valid && !result.unavailable && t('automations.form.missing.time')}
    </Typography>
  );
}

function WeekdayField({ value, onChange }: { value: number; onChange: (day: number) => void }) {
  const i18n = useI18n();
  return (
    <Field select label={i18n.t('automations.start.weekday')} value={value} onChange={event => onChange(Number(event.target.value))}>
      {MONDAY_FIRST.map(day => <MenuItem key={day} value={day}>{weekdayName(day, i18n)}</MenuItem>)}
    </Field>
  );
}

/** What is chosen here may be long, so it has a line of its own and is never cut. */
const OWN_LINE = { '&&': { flexBasis: '100%' }, '& .MuiSelect-select': { whiteSpace: 'normal' } };

function WeekdaysField({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const i18n = useI18n();
  const inOrder = (days: readonly number[]) => MONDAY_FIRST.filter(day => days.includes(day));
  return (
    <Field
      select
      label={i18n.t('automations.start.weekdays')}
      value={value}
      onChange={event => {
        const days = inOrder([event.target.value].flat().map(Number));
        if (days.length) onChange(days);
      }}
      slotProps={{ select: { multiple: true, renderValue: days => i18n.formatList(inOrder(days as number[]).map(day => weekdayName(day, i18n))) } }}
    >
      {MONDAY_FIRST.map(day => (
        <MenuItem key={day} value={day}>
          <Tick isChosen={value.includes(day)} sx={{ mr: 1 }} />
          <ListItemText primary={weekdayName(day, i18n)} />
        </MenuItem>
      ))}
    </Field>
  );
}

function DayOfMonthFields({ value, onChange }: { value: DayOfMonth; onChange: (day: DayOfMonth) => void }) {
  const { t } = useI18n();
  const nth = typeof value === 'object' ? value : undefined;
  const choose = (chosen: string) => {
    if (chosen === 'last') return onChange(chosen);
    const place = NTH.find(item => chosen === `nth-${item}`);
    onChange(place ? { nth: place, weekday: nth?.weekday ?? 1 } : Number(chosen));
  };
  return (
    <>
      <Box sx={OWN_LINE}>
        <Field select label={t('automations.start.dayOfMonth')} value={nth ? `nth-${nth.nth}` : String(value)} onChange={event => choose(event.target.value)}>
          <MenuItem value="last">{t('automations.start.onDay.last')}</MenuItem>
          {NTH.map(item => <MenuItem key={item} value={`nth-${item}`}>{t(`automations.start.onNth.${item}`)}</MenuItem>)}
          {upTo(31).map(day => <MenuItem key={day} value={String(day)}>{day}</MenuItem>)}
        </Field>
      </Box>
      {nth && <WeekdayField value={nth.weekday} onChange={weekday => onChange({ ...nth, weekday })} />}
    </>
  );
}

function DayOfYearFields({ value, onChange }: { value: Extract<Rhythm, { every: 'year' }>; onChange: (next: Rhythm) => void }) {
  const { t, formatDate } = useI18n();
  return (
    <>
      <Field select label={t('automations.start.month')} value={value.month} onChange={event => onChange({ ...value, month: Number(event.target.value) })}>
        {upTo(12).map(month => <MenuItem key={month} value={month}>{formatDate(new Date(2000, month - 1, 1), { month: 'long' })}</MenuItem>)}
      </Field>
      <Field select label={t('automations.start.dayOfMonth')} value={value.day} onChange={event => onChange({ ...value, day: Number(event.target.value) })}>
        {upTo(new Date(2000, value.month, 0).getDate()).map(day => <MenuItem key={day} value={day}>{day}</MenuItem>)}
      </Field>
    </>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (day: string) => void }) {
  return <Field type="date" label={label} value={value} onChange={event => { if (event.target.value) onChange(event.target.value); }} />;
}

/** A schedule in a person's words. A pattern of one's own is one of the choices. */
export default function HowOften({ timetable, onChange, catchUp, onCatchUpChange }: HowOftenProps) {
  const { cron, timezone, everyWeeks } = timetable;
  const { t, locale } = useI18n();
  const [isPattern, setIsPattern] = useState(() => rhythmOf(cron) === undefined);
  const rhythm = isPattern ? undefined : rhythmOf(cron);
  const kind: HowOftenKind = rhythm?.every === 'week' && everyWeeks ? 'otherWeek' : rhythm?.every ?? 'pattern';
  const put = (next: Rhythm) => onChange({ ...timetable, cron: cronOf(next) });
  const choose = (next: HowOftenKind) => {
    setIsPattern(next === 'pattern');
    onChange({
      timezone,
      cron: next === 'pattern' ? cron : cronOf(changedTo(next, rhythm, timezone)),
      everyWeeks: next === 'otherWeek' ? { count: 2, from: dayIn(new Date(serverNow()), timezone) } : undefined,
    });
  };

  return (
    <Stack useFlexGap spacing={1.5}>
      <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: 'wrap', '& > *': { flex: '1 1 140px' } }}>
        <Field select label={t('automations.start.howOften')} value={kind} onChange={event => choose(event.target.value as HowOftenKind)}>
          {HOW_OFTEN.filter(item => onCatchUpChange || !ONLY_TIMETABLE.includes(item)).map(item => <MenuItem key={item} value={item}>{t(`automations.start.every.${item}`)}</MenuItem>)}
        </Field>
        {rhythm && 'count' in rhythm && (
          <Field select label={t(`automations.start.count.${rhythm.every}`)} value={rhythm.count} onChange={event => put({ every: rhythm.every, count: Number(event.target.value) })}>
            {evenSteps(rhythm.every).map(count => <MenuItem key={count} value={count}>{count}</MenuItem>)}
          </Field>
        )}
        {rhythm?.every === 'once' && <DateField label={t('automations.start.date')} value={rhythm.on} onChange={on => put({ ...rhythm, on })} />}
        {rhythm?.every === 'week' && <Box sx={OWN_LINE}><WeekdaysField value={rhythm.on} onChange={on => put({ ...rhythm, on })} /></Box>}
        {rhythm?.every === 'week' && everyWeeks && (
          <DateField label={t('automations.start.firstWeek')} value={everyWeeks.from} onChange={from => onChange({ ...timetable, everyWeeks: { ...everyWeeks, from } })} />
        )}
        {rhythm?.every === 'month' && <DayOfMonthFields value={rhythm.on} onChange={on => put({ ...rhythm, on })} />}
        {rhythm?.every === 'year' && <DayOfYearFields value={rhythm} onChange={put} />}
        {rhythm && 'at' in rhythm && (
          <Field type="time" label={t('automations.start.time')} value={rhythm.at} onChange={event => { if (event.target.value) put({ ...rhythm, at: event.target.value }); }} />
        )}
        {!rhythm && (
          <Field label={t('automations.start.pattern')} help={t('automations.start.patternHelp')} value={cron} onChange={event => onChange({ ...timetable, cron: event.target.value })} />
        )}
      </Stack>
      <NextStarts timetable={timetable} />
      {onCatchUpChange && (
        <FormControlLabel
          control={<Checkbox checked={catchUp} onChange={event => onCatchUpChange(event.target.checked)} />}
          label={t('automations.start.catchUp')}
        />
      )}
      <Fold title={timezone ? t('automations.form.choice', { what: t('automations.start.zoneFold'), chosen: timeZoneName(timezone, locale) }) : t('automations.start.zoneFold')} defaultOpen={Boolean(ownZoneIfNot(timezone))}>
        <TimeZoneField value={timezone} onChange={zone => onChange({ ...timetable, timezone: zone })} />
      </Fold>
    </Stack>
  );
}
