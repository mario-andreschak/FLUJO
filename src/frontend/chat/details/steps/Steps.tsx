'use client';

import { Suspense } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { isHeldBeforeStep } from '../../store';
import { useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Quiet, Section } from '../pieces';
import type { PartProps } from '../types';
import { useChangesOf } from '../useServerCopy';
import { useStepEvents } from '../useStepEvents';
import { useUsage } from '../useUsage';
import { useWork } from '../useWork';
import { StepByStep } from './StepByStep';
import { WorkTree } from './WorkTree';

const ExecutedFlowPanel = lazyOptional(
  () => import('@/frontend/components/Chat/ExecutedFlowPanel'), { name: 'DetailsPath' });

/** Where the work went through the agent. */
function Path({ chatId, agentId, visited }: { chatId: string; agentId: string; visited: string[] }) {
  const { t } = useI18n();
  const runId = useChatStore(state => state.chats.get(chatId)?.run?.id);
  const entered = useStepEvents(chatId).findLast(event => event.type === 'node:enter' && !event.depth);
  const workingNodeId = runId !== undefined && entered?.type === 'node:enter' ? entered.node.nodeId : undefined;
  return (
    <Section title={t('chat.details.steps.path')}>
      <div style={{ height: 320 }}>
        <Suspense>
          <ExecutedFlowPanel
            conversationId={chatId}
            flowId={agentId}
            agentRevision={runId}
            executedNodeIds={visited}
            workingNodeId={workingNodeId}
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
  const isHeld = useChatStore(state => isHeldBeforeStep(state, chatId));
  const stepByStep = <StepByStep chatId={chatId} talk={talk} since={work.turns.at(-1)?.startedAt} />;
  return (
    <>
      {isHeld && stepByStep}
      {answerer?.kind === 'agent' && <Path chatId={chatId} agentId={answerer.id} visited={visited} />}
      <Section title={t('chat.details.steps.title')}>
        {cost && <Quiet>{cost}</Quiet>}
        <WorkTree work={work} talk={talk} openedChatId={chatId} />
      </Section>
      {!isHeld && stepByStep}
    </>
  );
}
