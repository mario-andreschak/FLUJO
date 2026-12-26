'use client';

import { useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Alert, Box, Button, Link as TextLink, Stack, Switch, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { ItemRow, MainButton, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { sentence, whenText, type Fix } from '@/frontend/utils/automationText';
import { folderName } from '@/frontend/chat/setup/projects';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { automationAiGate, type PlannedExecution } from '@/shared/types/plannedExecution';
import { BringItBack } from '@/frontend/components/trash/Gone';
import RunsWhileOpen from '../RunsWhileOpen';
import { automationState } from './automationState';
import LastRuns from './LastRuns';
import StateText from './StateText';
import TechnicalText from './TechnicalText';
import type { PageNames } from './useAutomationNames';

/** The rules somebody set on purpose, one line each. */
function useRules(names: PageNames) {
  const { t, formatList } = useI18n();
  return (execution: PlannedExecution): string[] => {
    const gate = automationAiGate(execution);
    const { overlapStrategy = 'queue', startRestriction, superExclusive, emergency, approvalPolicy = 'auto', workFolder, given } = execution;
    return [
      ...(workFolder ? [t('automations.rule.folder', { folder: folderName(workFolder) })] : []),
      ...(given?.apps ? [t('automations.rule.apps', { apps: formatList(given.apps.map(({ server }) => names.app(server))) })] : []),
      ...(given?.instructions ? [t('automations.rule.instructions', { instructions: given.instructions })] : []),
      ...(gate ? [t('automations.rule.condition', { condition: gate.condition })] : []),
      ...(approvalPolicy === 'auto' ? [] : [t(`automations.rule.asks.${approvalPolicy}`)]),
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
  /** A run was asked for, or what it needs is back. */
  onRan: () => void;
}

export default function AutomationDetails({ entry, at, names, menu, onEdit, onSwitch, onTakeOver, onClearStarts, onRan }: AutomationDetailsProps) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const titleId = useId();
  const isLookOnly = useIsLookOnly();
  const rulesOf = useRules(names);
  const [notStarted, setNotStarted] = useState<{ text: string; technical?: string }>();
  const { execution, status: { waitingStarts }, lastRun, missing, now = NONE, needsStarter, mayNotRun, runsFor } = entry;
  const shown = automationState(entry, at, i18n, names);
  const agent = names.runs(execution);

  const run = async (interruptedRunId?: string) => {
    setNotStarted(undefined);
    const answer = await plannedExecutionsService.runNow(execution.id, interruptedRunId);
    if (!answer.success) {
      setNotStarted(answer.lostContact ? { text: t('automations.page.noAnswer') } : { text: t('automations.page.notStarted'), technical: answer.error });
    }
    onRan();
  };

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
        <StateText shown={shown} />
        {!!waitingStarts && <QuietButton changes size="small" onClick={onClearStarts}>{tp('automations.page.clearStarts', waitingStarts)}</QuietButton>}
        {missing && <BringItBack gone={missing} onBack={onRan} />}
        {shown.fix && <Solve fix={shown.fix} onEdit={onEdit} />}
        {shown.technical && <TechnicalText>{shown.technical}</TechnicalText>}
      </Box>
      {notStarted && !missing && (
        <Alert severity="error" onClose={() => setNotStarted(undefined)}>
          {notStarted.text}
          {notStarted.technical && <TechnicalText>{notStarted.technical}</TechnicalText>}
        </Alert>
      )}
      {(needsStarter || mayNotRun?.canTakeOver) && (
        <Alert severity="info" action={<QuietButton changes size="small" onClick={onTakeOver}>{t('automations.page.takeOver')}</QuietButton>}>
          {t(needsStarter ? 'automations.page.needsStarter' : 'automations.page.needsOther')}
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
        <LastRuns execution={execution} lastRunId={lastRun?.runId} now={now} at={at} names={names} onRunAgain={runId => void run(runId)} />
      </Section>
    </Stack>
  );
}
