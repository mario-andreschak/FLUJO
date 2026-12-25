'use client';

import { Box, Stack, Typography } from '@mui/material';
import { AgentProvider, useAgentFeedback, useAgentPage } from '@/frontend/components/AgentWithMemory/AgentContext';
import AgentGone from '@/frontend/components/AgentWithMemory/AgentGone';
import { listHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import Overview from '@/frontend/components/AgentWithMemory/Overview';
import ProblemNote from '@/frontend/components/AgentWithMemory/ProblemNote';
import { useAgent } from '@/frontend/components/AgentWithMemory/useAgent';
import { useAgentActions } from '@/frontend/components/AgentWithMemory/useAgentActions';
import Spinner from '@/frontend/components/shared/Spinner';
import { MoreMenu, QuietButton, StatusLabel, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

function Head({ onDelete }: { onDelete: () => void }) {
  const { t } = useI18n();
  const { detail: { persona }, hrefTo } = useAgentPage();
  const { status, main, more, sheet } = useAgentActions({ onDelete });
  return (
    <Stack spacing={1.5}>
      <div>
        <Typography component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{persona.name}</Typography>
        {status && <StatusLabel state={status.state} label={t(status.key)} />}
      </div>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {main}
        <QuietButton href={hrefTo({ tab: 'overview' })}>{t('agents.open')}</QuietButton>
        <MoreMenu label={t('agentPage.more', { name: persona.name })} items={more} />
      </Box>
      {sheet}
    </Stack>
  );
}

/** An agent with memory: its goal, what it does now and what it may do on its own. The rest is on its page. */
export default function MemoryDetails({ id, onDelete }: { id: string; onDelete: () => void }) {
  const { load, reload, change } = useAgent(id);
  const { problem, forgetProblem, undoItems, dismissUndo, act, offerUndo } = useAgentFeedback(change);
  if (load.kind === 'loading') return <Spinner />;
  if (load.kind !== 'ready') return <AgentGone load={load} reload={reload} listHref={listHref()} />;
  return (
    <AgentProvider detail={load.detail} change={change} reload={reload} act={act} offerUndo={offerUndo}>
      <Stack component="section" aria-label={load.detail.persona.name} spacing={3} sx={{ minWidth: 0, pb: 4 }}>
        <Head onDelete={onDelete} />
        {problem && <ProblemNote problem={problem} onClose={forgetProblem} />}
        <Overview />
      </Stack>
      <UndoToast items={undoItems} onDismiss={dismissUndo} />
    </AgentProvider>
  );
}
