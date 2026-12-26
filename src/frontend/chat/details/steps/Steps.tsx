'use client';

import { Suspense } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Quiet, Section } from '../pieces';
import type { PartProps } from '../types';
import { useChangesOf } from '../useServerCopy';
import { useUsage } from '../useUsage';
import { useWork } from '../useWork';
import { StepByStep } from './StepByStep';
import { WorkTree } from './WorkTree';

const ExecutedFlowPanel = lazyOptional(
  () => import('@/frontend/components/Chat/ExecutedFlowPanel'), { name: 'DetailsPath' });

/** Where the work went through the agent. */
function Path({ chatId, agentId, visited }: { chatId: string; agentId: string; visited: string[] }) {
  const { t } = useI18n();
  const run = useChatStore(state => state.chats.get(chatId)?.run);
  return (
    <Section title={t('chat.details.steps.path')}>
      <div style={{ height: 320 }}>
        <Suspense>
          <ExecutedFlowPanel
            conversationId={chatId}
            flowId={agentId}
            agentRevision={run?.id}
            executedNodeIds={visited}
            workingNodeId={run?.at?.step}
          />
        </Suspense>
      </div>
    </Section>
  );
}

/** All of the work as a tree: what the AI did, what its helpers did, how long it took and what it cost. */
export default function Steps({ chatId, talk }: PartProps) {
  const { t } = useI18n();
  const costWords = useCostWords();
  const answerer = useChatStore(state => state.chats.get(chatId)?.setup?.answerer);
  const usage = useUsage(chatId, useChangesOf(chatId, 'usage')).value?.usage;
  const cost = costWords(usage);
  const work = useWork(chatId, talk);
  /** Every step that asked an AI counts what it used, also in work that is not read here. */
  const visited = [...new Set([
    ...Object.keys(usage?.byNode ?? {}),
    ...work.pages.flatMap(({ messages }) => messages.flatMap(({ processNodeId }) => processNodeId ?? [])),
  ])];
  return (
    <>
      <StepByStep chatId={chatId} talk={talk} since={work.turns.at(-1)?.startedAt} />
      {answerer?.kind === 'agent' && <Path chatId={chatId} agentId={answerer.id} visited={visited} />}
      <Section title={t('chat.details.steps.title')}>
        {cost && <Quiet>{cost}</Quiet>}
        <WorkTree work={work} talk={talk} openedChatId={chatId} />
      </Section>
    </>
  );
}
