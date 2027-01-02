"use client";

import React, { useEffect, useState } from 'react';
import { Box, Stack } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { PageLayout, TabbedContent, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { KnownAnswers } from '@/frontend/hooks/useReading';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { AgentProvider, useAgentFeedback } from './AgentContext';
import AgentGone from './AgentGone';
import AgentHead from './AgentHead';
import { AGENT_TABS, agentHref, agentPlace, listHref } from './agentPlace';
import History from './History';
import Memory from './memory/Memory';
import Overview from './Overview';
import ProblemNote from './ProblemNote';
import Setup from './setup/Setup';
import Tasks from './tasks/Tasks';
import { useAgent } from './useAgent';

const CONTENT = { overview: Overview, setup: Setup, memory: Memory, tasks: Tasks, history: History };

/** The page of one agent with memory. Give it the id as `key`, so another agent starts with a fresh page. */
export default function AgentWithMemory({ agentId }: { agentId: string }) {
  const { t } = useI18n();
  const params = useSearchOf(`/personas/${encodeURIComponent(agentId)}`);
  const place = agentPlace(params);
  const { load, reload, change, alsoRead, showEndedTasks, saveState } = useAgent(agentId, place.tab === 'tasks' ? place.section : undefined);
  const { problem, forgetProblem, undoItems, dismissUndo, act, offerUndo } = useAgentFeedback(change);

  const [partsRead] = useState(() => new Map<string, unknown>());

  const here = agentHref(agentId, place);
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search);
    const area = asked.get('area');
    if (area && (area !== place.tab || (asked.get('section') ?? undefined) !== place.section)) {
      writeAddress('replaceState', here);
    }
  }, [here, place.section, place.tab]);

  if (load.kind === 'loading') {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 12 }}>
        <Spinner />
      </Box>
    );
  }
  if (load.kind !== 'ready') {
    return (
      <Box sx={{ maxWidth: 960, mx: 'auto', p: { xs: 2, sm: 3 } }}>
        <AgentGone agentId={agentId} load={load} reload={reload} listHref={listHref()} />
      </Box>
    );
  }
  const Content = CONTENT[place.tab];
  return (
    <AgentProvider
      detail={load.detail}
      change={change}
      reload={reload}
      alsoRead={alsoRead}
      showEndedTasks={showEndedTasks}
      act={act}
      offerUndo={offerUndo}
      from={place.from}
    >
      <PageLayout head={<AgentHead saveState={saveState} cameFromAll={place.from === 'all'} />} width={960}>
        <TabbedContent
          label={t('agentPage.tabs', { name: load.detail.persona.name })}
          tabs={AGENT_TABS.map((key) => ({ key, label: t(`agentPage.tab.${key}`) }))}
          selected={place.tab}
          onSelect={(tab) => writeAddress('pushState', agentHref(agentId, { tab, from: place.from }))}
        >
          <Stack spacing={3} sx={{ pt: 1.5, minWidth: 0 }}>
            {problem ? <ProblemNote problem={problem} onClose={forgetProblem} /> : null}
            <KnownAnswers value={partsRead}><Content key={place.tab} section={place.section} /></KnownAnswers>
          </Stack>
        </TabbedContent>
      </PageLayout>
      <UndoToast items={undoItems} onDismiss={dismissUndo} />
    </AgentProvider>
  );
}
