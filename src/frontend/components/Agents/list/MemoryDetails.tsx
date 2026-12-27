'use client';

import { Stack } from '@mui/material';
import { AgentProvider, useAgentFeedback, useAgentPage } from '@/frontend/components/AgentWithMemory/AgentContext';
import AgentGone from '@/frontend/components/AgentWithMemory/AgentGone';
import { listHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import Overview from '@/frontend/components/AgentWithMemory/Overview';
import ProblemNote from '@/frontend/components/AgentWithMemory/ProblemNote';
import { useAgent } from '@/frontend/components/AgentWithMemory/useAgent';
import { useAgentActions } from '@/frontend/components/AgentWithMemory/useAgentActions';
import Spinner from '@/frontend/components/shared/Spinner';
import { DetailsHead, MoreMenu, SecondButton, StatusLabel, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

function Head({ folders, onDelete }: { folders: string[]; onDelete: () => void }) {
  const { t } = useI18n();
  const { detail: { persona }, hrefTo } = useAgentPage();
  const { status, main, more, sheet } = useAgentActions({ onDelete, folders });
  return (
    <>
      <DetailsHead
        id={`memory-${persona.id}-title`}
        name={persona.name}
        about={status && <StatusLabel state={status.state} label={t(status.key)} />}
        menu={<MoreMenu label={t('agentPage.more', { name: persona.name })} items={more} />}
      >
        {main}
        <SecondButton href={hrefTo({ tab: 'overview' })}>{t('agents.open')}</SecondButton>
      </DetailsHead>
      {sheet}
    </>
  );
}

/** An agent with memory: its goal, what it does now and what it may do on its own. The rest is on its page. */
export default function MemoryDetails({ id, folders, onDelete }: { id: string; folders: string[]; onDelete: () => void }) {
  const { load, ...agent } = useAgent(id);
  const { problem, forgetProblem, undoItems, dismissUndo, act, offerUndo } = useAgentFeedback(agent.change);
  if (load.kind === 'loading') return <Spinner />;
  if (load.kind !== 'ready') return <AgentGone agentId={id} load={load} reload={agent.reload} listHref={listHref()} />;
  return (
    <AgentProvider detail={load.detail} {...agent} act={act} offerUndo={offerUndo}>
      <Stack component="section" aria-label={load.detail.persona.name} spacing={3} sx={{ minWidth: 0, pb: 4 }}>
        <Head folders={folders} onDelete={onDelete} />
        {problem && <ProblemNote problem={problem} onClose={forgetProblem} />}
        <Overview />
      </Stack>
      <UndoToast items={undoItems} onDismiss={dismissUndo} />
    </AgentProvider>
  );
}
