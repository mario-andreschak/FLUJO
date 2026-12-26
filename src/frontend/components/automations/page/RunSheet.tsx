'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Box, Link as TextLink, Stack, Typography } from '@mui/material';
import { QuietButton, Sheet, StatusLabel } from '@/frontend/components/ui';
import { useUsageWords } from '@/frontend/components/usage/useUsageWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { causeText, dayAndTime, sentence } from '@/frontend/utils/automationText';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { RichText } from '@/frontend/components/ui/RichText';
import { problemReportLine } from '@/frontend/utils/ticketText';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import type { ShownRun } from '@/shared/types/plannedExecution';
import { runState } from './automationState';
import TechnicalText from './TechnicalText';
import type { PageNames } from './useAutomationNames';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export function useRunFacts() {
  const { t, formatNumber } = useI18n();
  const { money } = useUsageWords();
  const inUnit = (value: number, unit: 'second' | 'minute' | 'hour') =>
    formatNumber(value, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });
  return {
    /** "2 min" */
    durationOf: ({ firedAt, finishedAt }: ShownRun): string | undefined => {
      if (!finishedAt) return undefined;
      const took = Date.parse(finishedAt) - Date.parse(firedAt);
      if (took < MINUTE) return inUnit(Math.max(1, Math.round(took / SECOND)), 'second');
      return took < HOUR ? inUnit(Math.round(took / MINUTE), 'minute') : inUnit(took / HOUR, 'hour');
    },
    /** Only where the AI service said it. */
    costOf: ({ usage }: ShownRun): string | undefined => usage?.costUsd ? money(usage.costUsd) : undefined,
    sizeOf: ({ usage }: ShownRun): string | undefined => usage?.totalTokens
      ? t('automations.run.tokens', {
          total: formatNumber(usage.totalTokens), input: formatNumber(usage.promptTokens), output: formatNumber(usage.completionTokens),
        })
      : undefined,
  };
}

/** Everything about one run: how it went, what came out, and its chat. */
export default function RunSheet({ record, at, names, onClose, onRunAgain }: {
  record?: ShownRun;
  at: number;
  names: PageNames;
  onClose: () => void;
  onRunAgain: (runId: string) => void;
}) {
  const i18n = useI18n();
  /** Stays while the sheet slides away. */
  const [shown, setShown] = useState(record);
  if (record && record !== shown) setShown(record);
  return (
    <Sheet open={record !== undefined} title={shown ? sentence(dayAndTime(shown.firedAt, at, i18n)) : ''} onClose={onClose}>
      {shown && <RunFacts record={shown} names={names} onRunAgain={onRunAgain} />}
    </Sheet>
  );
}

function RunFacts({ record, names, onRunAgain }: {
  record: ShownRun;
  names: PageNames;
  onRunAgain: (runId: string) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const { durationOf, sizeOf, costOf } = useRunFacts();
  const { state, text, detail, fix, technical } = runState(record, i18n, names);
  const chat = magicLinkPath({ kind: 'conversation', id: record.conversationId });
  return (
    <Stack useFlexGap spacing={2.5}>
      <div>
        {state ? <StatusLabel state={state} label={text} /> : <Typography component="span" variant="body2" sx={{ fontWeight: 570 }}>{text}</Typography>}
        {detail && <Typography color={state === 'failed' ? 'error' : undefined} sx={{ overflowWrap: 'anywhere' }}>{detail}</Typography>}
        {fix?.href && <TextLink component={Link} href={fix.href}>{fix.label}</TextLink>}
        <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
          {[causeText(record, i18n, names), durationOf(record), costOf(record), sizeOf(record)].filter(Boolean).join(' · ')}
        </Typography>
        {technical && detail !== technical && <TechnicalText>{technical}</TechnicalText>}
      </div>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', mx: -1.5, '&:empty': { display: 'none' } }}>
        {record.interrupted && <QuietButton changes onClick={() => onRunAgain(record.runId)}>{t('automations.run.again')}</QuietButton>}
        {record.hasChat && fix?.href !== chat && <QuietButton href={chat}>{t('automations.run.openChat')}</QuietButton>}
      </Stack>
      {record.stalled && <Typography>{t('automations.run.stalledWhy')}</Typography>}
      {record.problemReports?.length ? (
        <section aria-label={t('automations.run.problemsTitle')}>
          <Typography component="h3" variant="h3" sx={{ mb: 0.5 }}>{t('automations.run.problemsTitle')}</Typography>
          {record.problemReports.map(report => (
            <Typography key={`${report.kind}:${report.detail}`} variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mt: 0.5 }}>
              {problemReportLine(report, t)}
            </Typography>
          ))}
          {record.hasChat && <TextLink component={Link} href="/?tickets=problem-report" variant="body2">{t('automations.run.ticket')}</TextLink>}
        </section>
      ) : null}
      {record.status !== 'skipped' && (
        <section aria-label={t('automations.run.output')}>
          <Typography component="h3" variant="h3" sx={{ mb: 0.5 }}>{t('automations.run.output')}</Typography>
          {record.outputText
            ? <RichText text={withoutHelperNotes(record.outputText)} />
            : <Typography color="textSecondary">{t('automations.run.noOutput')}</Typography>}
        </section>
      )}
    </Stack>
  );
}
