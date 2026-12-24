'use client';

import { Suspense, useMemo } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Quiet, Section } from '../pieces';
import type { PartProps } from '../types';
import { useChangesOf } from '../useServerCopy';
import { useUsage } from '../useUsage';
import { WorkTree } from './WorkTree';

const ExecutedFlowPanel = lazyOptional(
  () => import('@/frontend/components/Chat/ExecutedFlowPanel'), { name: 'DetailsPath' });

/** Where the work went through the agent. */
function Path({ chatId, agentId }: { chatId: string; agentId: string }) {
  const { t } = useI18n();
  const pages = useChatStore(state => state.chats.get(chatId)?.pages);
  const runId = useChatStore(state => state.chats.get(chatId)?.run?.id);
  const visited = useMemo(
    () => [...new Set(pages?.flatMap(({ messages }) => messages.flatMap(({ processNodeId }) => processNodeId ?? [])))],
    [pages],
  );
  return (
    <Section title={t('chat.details.steps.path')}>
      <div style={{ height: 320 }}>
        <Suspense>
          <ExecutedFlowPanel conversationId={chatId} flowId={agentId} agentRevision={runId} executedNodeIds={visited} />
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
  const usage = useUsage(chatId, useChangesOf(chatId, 'requests')).value?.usage;
  const cost = costWords(usage);
  return (
    <>
      {answerer?.kind === 'agent' && <Path chatId={chatId} agentId={answerer.id} />}
      <Section title={t('chat.details.steps.title')}>
        {cost && <Quiet>{cost}</Quiet>}
        <WorkTree chatId={chatId} talk={talk} />
      </Section>
    </>
  );
}
