'use client';

import { useState } from 'react';
import { Autocomplete, Checkbox, FormControlLabel, MenuItem, Stack, Typography } from '@mui/material';
import NumberField from '@/frontend/components/models/page/NumberField';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { plannedExecutionsService, type SchedulePreviewResult } from '@/frontend/services/plannedExecutions';
import { dayAndTime, weekdayName } from '@/frontend/utils/automationText';
import { cronOf, rhythmOf, type Rhythm } from '@/utils/shared/cron';

const HOW_OFTEN = ['day', 'weekday', 'week', 'month', 'hours', 'minutes', 'seconds', 'pattern'] as const;
type HowOftenKind = typeof HOW_OFTEN[number];

const LAST = { seconds: 59, minutes: 59, hours: 23 } as const;
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, index) => index + 1);
const TYPING_MS = 300;

const isCounted = (kind: HowOftenKind): kind is keyof typeof LAST => kind in LAST;

/** The same time of day in another rhythm. */
function changedTo(kind: Exclude<HowOftenKind, 'pattern'>, before: Rhythm | undefined): Rhythm {
  const at = before && 'at' in before ? before.at : '09:00';
  if (isCounted(kind)) return { every: kind, count: kind === 'hours' ? 1 : 15 };
  if (kind === 'week') return { every: 'week', on: 1, at };
  return kind === 'month' ? { every: 'month', on: 1, at } : { every: kind, at };
}

interface HowOftenProps {
  cron: string;
  timezone?: string;
  onChange: (next: { cron: string; timezone?: string }) => void;
  /** Set for an automation that makes up for a start it missed while FLUJO was closed. */
  catchUp?: boolean;
  onCatchUpChange?: (catchUp: boolean) => void;
}

function NextStarts({ cron, timezone }: { cron: string; timezone?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [attempt, setAttempt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, { at: number; result: SchedulePreviewResult }>>({});
  const asked = JSON.stringify([cron, timezone, attempt]);
  useTimeout(() => {
    void plannedExecutionsService.previewSchedule(cron, timezone)
      .then(result => setAnswers(known => ({ ...known, [asked]: { at: Date.now(), result } })));
  }, TYPING_MS, asked);
  const { result, at = 0 } = answers[asked] ?? {};
  return (
    <Typography role="status" variant="body2" color={result && !result.valid ? 'error' : 'textSecondary'} sx={{ overflowWrap: 'anywhere' }}>
      {!result && t('automations.start.checking')}
      {result?.valid && (result.nextRuns.length
        ? t('automations.state.next', { when: result.nextRuns.map(next => dayAndTime(next, at, i18n)).join(' · ') })
        : t('automations.start.never'))}
      {result?.unavailable && <>{t('automations.start.notChecked')} <QuietButton size="small" onClick={() => setAttempt(attempt + 1)}>{t('common.tryAgain')}</QuietButton></>}
      {result && !result.valid && !result.unavailable && t('automations.form.missing.time')}
    </Typography>
  );
}

/** A schedule in a person's words. A pattern of one's own is one of the choices. */
export default function HowOften({ cron, timezone, onChange, catchUp, onCatchUpChange }: HowOftenProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [isPattern, setIsPattern] = useState(() => rhythmOf(cron) === undefined);
  const [isMoreOpen, setIsMoreOpen] = useState(Boolean(timezone));
  const rhythm = isPattern ? undefined : rhythmOf(cron);
  const kind: HowOftenKind = rhythm?.every ?? 'pattern';
  const put = (next: Rhythm) => onChange({ cron: cronOf(next), timezone });

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: 'wrap', '& > *': { flex: '1 1 140px' } }}>
        <Field
          select
          label={t('automations.start.howOften')}
          value={kind}
          onChange={event => {
            const next = event.target.value as HowOftenKind;
            setIsPattern(next === 'pattern');
            if (next !== 'pattern') put(changedTo(next, rhythm));
          }}
        >
          {HOW_OFTEN.map(item => <MenuItem key={item} value={item}>{t(`automations.start.every.${item}`)}</MenuItem>)}
        </Field>
        {rhythm && 'count' in rhythm && (
          <NumberField
            key={rhythm.every}
            label={t(`automations.start.count.${rhythm.every}`)}
            value={rhythm.count}
            min={1}
            max={LAST[rhythm.every]}
            wrong={t('automations.start.countWrong', { last: LAST[rhythm.every] })}
            onNumber={count => { if (count !== null) put({ every: rhythm.every, count: Math.floor(count) }); }}
          />
        )}
        {rhythm?.every === 'week' && (
          <Field select label={t('automations.start.weekday')} value={rhythm.on} onChange={event => put({ ...rhythm, on: Number(event.target.value) })}>
            {MONDAY_FIRST.map(day => <MenuItem key={day} value={day}>{weekdayName(day, i18n)}</MenuItem>)}
          </Field>
        )}
        {rhythm?.every === 'month' && (
          <Field select label={t('automations.start.dayOfMonth')} value={rhythm.on} onChange={event => put({ ...rhythm, on: Number(event.target.value) })}>
            {DAYS_OF_MONTH.map(day => <MenuItem key={day} value={day}>{day}</MenuItem>)}
          </Field>
        )}
        {rhythm && 'at' in rhythm && (
          <Field type="time" label={t('automations.start.time')} value={rhythm.at} onChange={event => { if (event.target.value) put({ ...rhythm, at: event.target.value }); }} />
        )}
        {!rhythm && (
          <Field label={t('automations.start.pattern')} help={t('automations.start.patternHelp')} value={cron} onChange={event => onChange({ cron: event.target.value, timezone })} />
        )}
      </Stack>
      <NextStarts cron={cron} timezone={timezone} />
      {onCatchUpChange && (
        <FormControlLabel
          control={<Checkbox checked={catchUp === true} onChange={event => onCatchUpChange(event.target.checked)} />}
          label={t('automations.start.catchUp')}
        />
      )}
      <Fold title={t('automations.start.zoneFold')} open={isMoreOpen} onToggle={setIsMoreOpen}>
        <Autocomplete
          options={Intl.supportedValuesOf('timeZone')}
          value={timezone ?? null}
          onChange={(_event, zone) => onChange({ cron, timezone: zone ?? undefined })}
          renderInput={params => (
            <Field {...params} label={t('automations.start.zone')} help={t('automations.start.zoneHelp')} placeholder={Intl.DateTimeFormat().resolvedOptions().timeZone} />
          )}
        />
      </Fold>
    </Stack>
  );
}
