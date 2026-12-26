import { Box, Typography } from '@mui/material';
import { CutText, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { clockText, dayAndTime, sentence } from '@/frontend/utils/automationText';
import type { ShownRun } from '@/shared/types/plannedExecution';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { plainLineOf } from '@/shared/utils/lineOf';
import { runState } from './automationState';
import { useRunFacts } from './RunSheet';
import type { PageNames } from './useAutomationNames';

/** "9:00 to 11:00" for starts of one day, or both with their day. */
function useWhen() {
  const i18n = useI18n();
  return ({ firedAt, missed }: ShownRun, at: number) => {
    if (!missed || missed.count === 1) return sentence(dayAndTime(firedAt, at, i18n));
    const isOneDay = new Date(missed.from).toDateString() === new Date(missed.to).toDateString();
    return sentence(i18n.t('automations.run.fromTo', { from: dayAndTime(missed.from, at, i18n), to: isOneDay ? clockText(missed.to, i18n) : dayAndTime(missed.to, at, i18n) }));
  };
}

/** One run in a list, with its automation in the list of a day. */
export default function RunRow({ record, at, names, name, before = 0, onSelect, onRunNow }: {
  record: ShownRun;
  at: number;
  names: PageNames;
  /** The automation, where runs of several stand together. */
  name?: string;
  /** How many runs of it on the same day this one stands for. */
  before?: number;
  onSelect: () => void;
  /** For a start that was left out and that nothing has made up for. */
  onRunNow?: () => void;
}) {
  const i18n = useI18n();
  const { durationOf, costOf } = useRunFacts();
  const { state, text, detail } = runState(record, i18n, names);
  const problems = record.problemReports?.length ?? 0;
  const answer = plainLineOf(withoutHelperNotes(record.outputText ?? ''));
  const whenOf = useWhen();
  const due = record.cause?.due;
  const facts = [
    record.missed && record.missed.count > 1 ? i18n.tp('automations.run.leftOutSeveral', record.missed.count) : text,
    ...(state === 'done' ? [durationOf(record)] : []),
    costOf(record),
    ...(before ? [i18n.tp('automations.plan.ranOften', before)] : []),
    ...(due ? [i18n.t('automations.run.plannedFor', { when: dayAndTime(due, at, i18n) })] : []),
    ...(record.stalled ? [i18n.t('automations.run.stalled')] : []),
    ...(problems ? [i18n.tp('automations.run.problems', problems)] : []),
  ].filter(Boolean).join(' · ');
  return (
    <Box component={name ? 'div' : 'li'} sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <ItemRow
        onSelect={onSelect}
        leading={name && <Typography component="span" color="textSecondary" sx={{ minWidth: 72, fontVariantNumeric: 'tabular-nums' }}>{clockText(record.firedAt, i18n)}</Typography>}
        primary={name ? <Typography component="span" sx={{ fontWeight: 600 }}>{name}</Typography> : whenOf(record, at)}
        secondary={state !== 'done' && detail ? detail : answer && <CutText sx={{ font: 'inherit' }}>{answer}</CutText>}
        trailing={onRunNow && <QuietButton changes size="small" onClick={() => onRunNow()}>{i18n.t('automations.run.runIt')}</QuietButton>}
        state={<Typography component="span" variant="body2" color={state === 'failed' ? 'error' : 'textSecondary'} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{facts}</Typography>}
      />
    </Box>
  );
}
