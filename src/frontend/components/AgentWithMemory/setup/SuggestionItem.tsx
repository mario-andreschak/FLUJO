"use client";

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Fold, QuietButton, StatusLabel, type StatusLabelProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BehaviorOutcomeMetric, BehaviorProposalStatus, BehaviorProposalWithOutcome } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';

const STATE: Record<BehaviorProposalStatus, StatusLabelProps['state']> = {
  validation_failed: 'paused',
  awaiting_approval: 'needs-you',
  approved: 'needs-you',
  rejected: 'paused',
  activated: 'done',
  rolled_back: 'paused',
};

const SOURCE = {
  user_statement: 'agentPage.suggestions.fromYou',
  tool_result: 'agentPage.suggestions.fromApp',
  activity: 'agentPage.suggestions.fromWork',
} as const;

function Results({ outcome }: { outcome: BehaviorOutcomeMetric }) {
  const { t, tp, formatNumber } = useI18n();
  const { baseline, observed, verdict, verdictReason } = outcome;
  const percent = (rate: number) => formatNumber(rate, { style: 'percent', maximumFractionDigits: 1 });
  return (
    <Typography component="div" variant="body2" color="textSecondary">
      <div>{t(`agentPage.suggestions.result.${verdict}`)}{verdict === 'rolled_back' && verdictReason ? ` ${verdictReason}` : ''}</div>
      <div>{tp('agentPage.suggestions.before', baseline.samples, { rate: percent(baseline.successRate) })}</div>
      <div>{tp('agentPage.suggestions.since', observed.samples, { rate: percent(observed.successRate) })}</div>
    </Typography>
  );
}

export default function SuggestionItem({ suggestion, onUse, onReject, onStop, onShare }: {
  suggestion: BehaviorProposalWithOutcome;
  onUse: () => void;
  onReject: () => void;
  onStop: () => void;
  onShare: () => void;
}) {
  const { t, formatDate, formatList } = useI18n();
  const { detail } = useAgentPage();
  const { status, evalResults, validation, evidenceRefs, promotedRoleVersionId, outcome } = suggestion;
  const ability = detail.persona.composition?.behaviors?.find(({ ref, slotKey }) => (
    ref === suggestion.behaviorId || slotKey === suggestion.slotKey
  ));
  const checked = evalResults.length > 0 && evalResults.every(({ passed }) => passed) && validation.errorCount === 0;
  const isOver = status === 'rejected' || status === 'rolled_back';
  const waits = status === 'awaiting_approval' || status === 'approved';
  const sources = [...new Set(evidenceRefs.map(({ kind }) => (
    t(kind in SOURCE ? SOURCE[kind as keyof typeof SOURCE] : 'agentPage.suggestions.fromNotes')
  )))];
  return (
    <Stack useFlexGap spacing={0.75} sx={{ py: 1.5, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography component="h3" variant="h3">{suggestion.changeSummary ?? suggestion.rationale}</Typography>
      <StatusLabel
        state={STATE[status]}
        label={t(`agentPage.suggestions.status.${status}`)}
        detail={[ability?.name, formatDate(suggestion.updatedAt, { dateStyle: 'medium' })].filter(Boolean).join(' · ')}
      />
      {suggestion.changeSummary ? <Typography color="textSecondary">{suggestion.rationale}</Typography> : null}
      {outcome ? <Results outcome={outcome} /> : null}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, ml: -1.5 }}>
        {waits || (isOver && checked) ? <QuietButton changes onClick={onUse}>{t('agentPage.suggestions.use')}</QuietButton> : null}
        {waits || status === 'validation_failed' ? <QuietButton changes onClick={onReject}>{t('agentPage.suggestions.reject')}</QuietButton> : null}
        {status === 'activated' ? <QuietButton changes onClick={onStop}>{t('agentPage.suggestions.stop')}</QuietButton> : null}
        {status === 'activated' && !promotedRoleVersionId ? <QuietButton changes onClick={onShare}>{t('agentPage.suggestions.share')}</QuietButton> : null}
        {promotedRoleVersionId ? (
          <QuietButton href={withWorkspaceUrl(`/flows?new=template&template=${encodeURIComponent(detail.roleVersion.roleDefinitionId)}`)}>{t('agentPage.suggestions.openTemplate')}</QuietButton>
        ) : null}
      </Box>
      <Fold title={t('ui.details')}>
        <Typography component="div" variant="body2" color="textSecondary">
          {sources.length > 0 ? <div>{t('agentPage.suggestions.basedOn', { sources: formatList(sources) })}</div> : null}
          <div>{t(checked ? 'agentPage.suggestions.checked' : 'agentPage.suggestions.notChecked')}</div>
          {validation.issues.map(({ message }) => <div key={message}>{message}</div>)}
        </Typography>
      </Fold>
    </Stack>
  );
}
