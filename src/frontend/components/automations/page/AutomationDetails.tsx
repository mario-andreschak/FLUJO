'use client';

import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { Alert, Box, Button, Link as TextLink, Stack, Switch, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { ItemRow, MainButton, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { sentence, whenText, type Fix } from '@/frontend/utils/automationText';
import { folderName } from '@/frontend/chat/setup/projects';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { automationAiGate, tellOf, type PlannedExecution } from '@/shared/types/plannedExecution';
import { BringItBack, GoneLine } from '@/frontend/components/trash/Gone';
import RunsWhileOpen from '../RunsWhileOpen';
import { automationState } from './automationState';
import LastRuns from './LastRuns';
import MonthUse from './MonthUse';
import NextStart, { type Pause } from './NextStart';
import StateText from './StateText';
import TechnicalText from './TechnicalText';
import type { PageNames } from './useAutomationNames';
import { useRunNow } from './useRunNow';

/** The rules somebody set on purpose, one line each. */
function useRules(names: PageNames) {
  const { t, formatList } = useI18n();
  return (execution: PlannedExecution): string[] => {
    const gate = automationAiGate(execution);
    const tell = tellOf(execution);
    const { overlapStrategy = 'queue', startRestriction, superExclusive, emergency, approvalPolicy = 'auto', workFolder, given } = execution;
    return [
      ...(workFolder ? [t('automations.rule.folder', { folder: folderName(workFolder) })] : []),
      ...(given?.apps ? [t('automations.rule.apps', { apps: formatList(given.apps.map(({ server }) => names.app(server))) })] : []),
      ...(given?.instructions ? [t('automations.rule.instructions', { instructions: given.instructions })] : []),
      ...(gate ? [t('automations.rule.condition', { condition: gate.condition })] : []),
      ...(approvalPolicy === 'auto' ? [] : [t(`automations.rule.asks.${approvalPolicy}`)]),
      ...(tell === 'always' ? [] : [t(`automations.rule.tell.${tell}`)]),
      ...(overlapStrategy === 'queue' ? [] : [t(`automations.rule.overlap.${overlapStrategy}`)]),
      ...(startRestriction === 'exclusive' ? [t('automations.rule.alone')] : []),
      ...(superExclusive ? [t('automations.rule.holdsOthers')] : []),
      ...(emergency ? [t('automations.rule.stopsChats')] : []),
    ];
  };
}

function Solve({ fix, onEdit }: { fix: Fix; onEdit: () => void }) {
  return fix.href ? <TextLink component={Link} href={fix.href}>{fix.label}</TextLink> : <QuietButton changes size="small" onClick={onEdit}>{fix.label}</QuietButton>;
}

const NONE: readonly never[] = [];

export interface AutomationDetailsProps {
  entry: PlannedExecutionListEntry;
  at: number;
  names: PageNames;
  menu: ReactNode;
  onEdit: () => void;
  onSwitch: (enabled: boolean) => void;
  /** Saves it unchanged, so from now on it acts for the person who presses this. */
  onTakeOver: () => void;
  onClearStarts: () => void;
  onPause: Pause;
  /** A run was asked for, or what it needs is back. */
  onRan: () => void;
}

export default function AutomationDetails({ entry, at, names, menu, onEdit, onSwitch, onTakeOver, onClearStarts, onPause, onRan }: AutomationDetailsProps) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const titleId = useId();
  const isLookOnly = useIsLookOnly();
  const rulesOf = useRules(names);
  const { execution, status: { waitingStarts, nextRun }, lastRun, missing, now = NONE, needsStarter, mayNotRun, runsFor } = entry;
  const shown = automationState(entry, at, i18n, names);
  const agent = names.runs(execution);
  const goesOnWith = missing?.goesOnWith;

  const { run, notStarted } = useRunNow(execution.id, onRan);

  return (
    <Stack component="section" aria-labelledby={titleId} spacing={2.5} sx={{ minWidth: 0, pb: 4 }}>
      <div>
        <Typography id={titleId} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{execution.name}</Typography>
        <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{whenText(execution.trigger, i18n, names)}</Typography>
      </div>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <MainButton onClick={() => void run()}>{t('automations.page.runNow')}</MainButton>
        {!isLookOnly && <Button variant="outlined" color="inherit" onClick={onEdit}>{t('automations.page.edit')}</Button>}
        {menu}
        <Switch
          checked={execution.enabled}
          onChange={event => onSwitch(event.target.checked)}
          slotProps={{ input: { 'aria-label': t('automations.page.switch') } }}
          sx={{ ml: 'auto' }}
        />
      </Stack>
      <Box aria-live="polite">
        <Stack direction="row" useFlexGap spacing={0.5} sx={{ alignItems: 'center' }}>
          <StateText shown={{ ...shown, last: undefined }} />
          <NextStart execution={execution} start={nextRun} text={t('automations.pause.button')} onPause={onPause} />
        </Stack>
        {!!waitingStarts && <QuietButton changes size="small" onClick={onClearStarts}>{tp('automations.page.clearStarts', waitingStarts)}</QuietButton>}
        {missing && !missing.goesOnWith && <BringItBack gone={missing} onBack={onRan} />}
        {shown.fix && <Solve fix={shown.fix} onEdit={onEdit} />}
        {shown.canTryAgain && <QuietButton changes size="small" onClick={() => void run()}>{t('chat.talk.tryAgain')}</QuietButton>}
        {shown.technical && <TechnicalText>{shown.technical}</TechnicalText>}
      </Box>
      {goesOnWith?.kind === 'ai' && <GoneLine gone={missing!} goesOn={t('gone.goesOn.ai', { name: goesOnWith.name })} onBack={onRan} onChoose={onEdit} />}
      {(!missing || goesOnWith) && notStarted}
      {(needsStarter || mayNotRun?.canTakeOver) && (
        <Alert severity="info" action={<QuietButton changes size="small" onClick={onTakeOver}>{t('automations.page.takeOver')}</QuietButton>}>
          {t(needsStarter ? 'automations.page.needsStarter' : 'automations.page.needsOther')}
        </Alert>
      )}
      {mayNotRun && !mayNotRun.canTakeOver && (
        <Alert severity="info">
          {mayNotRun.who === 'owner' ? t('automations.page.needsOwner', { place: t('settings.group.people') }) : t('automations.page.needsSomebody')}
        </Alert>
      )}
      <Section title={t('automations.page.whatHappens')}>
        {agent && (
          <Box sx={{ mx: -1, borderBottom: 1, borderColor: 'divider' }}>
            <ItemRow
              href={execution.personaId ? `/personas/${encodeURIComponent(execution.personaId)}` : magicLinkPath(execution.modelId ? { kind: 'model', id: execution.modelId } : { kind: 'flow', id: execution.flowId })}
              primary={agent}
              state={<Typography component="span" variant="body2" color="textSecondary">{sentence(t(execution.personaId ? 'automations.page.agentWithMemory' : execution.modelId ? 'automations.page.ai' : 'automations.page.agent'))}</Typography>}
            />
          </Box>
        )}
        {execution.prompt.trim() && (
          <Typography component="blockquote" color="textSecondary" sx={{ m: 0, mt: 1, pl: 2, borderLeft: 2, borderColor: 'divider', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {execution.prompt}
          </Typography>
        )}
        {runsFor && (
          <Typography variant="body2" color="textSecondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
            {t('automations.page.runsFor', { name: runsFor })}
          </Typography>
        )}
        {rulesOf(execution).map(rule => <Typography key={rule} variant="body2" color="textSecondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>{rule}</Typography>)}
      </Section>
      <RunsWhileOpen />
      <Section title={t('automations.page.lastRuns')}>
        <MonthUse id={execution.id} />
        <LastRuns execution={execution} lastRunId={lastRun?.runId} now={now} at={at} names={names} onRun={runId => void run(runId)} />
      </Section>
    </Stack>
  );
}
