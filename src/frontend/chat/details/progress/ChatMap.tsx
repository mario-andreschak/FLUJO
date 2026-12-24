'use client';

import { useCallback } from 'react';
import { useMediaQuery } from '@mui/material';
import ChainFlowTree from '@/frontend/components/ConversationChainGraph/ChainFlowTree';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { useChatStore } from '../../store/react';
import { Quiet, Waiting } from '../pieces';
import { useDetails } from '../place';
import type { ItemProps } from '../types';
import { useServerCopy } from '../useServerCopy';
import { useChangesOfHelpers } from './useHelpers';

/** All chats that belong together, the one the person started at the top. */
export default function ChatMap({ chatId }: ItemProps) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const rootId = useChatStore(state => state.rows.get(chatId)?.rootConversationId) ?? chatId;
  const read = useCallback(
    async () => (await chatService.getConversationChains({ rootId, limit: 1 })).chains.at(0) ?? null,
    [rootId],
  );
  const copy = useServerCopy(read, `${useChangesOfHelpers(chatId)} ${useChangesOfHelpers(rootId)}`);
  const chain = copy.value;
  if (chain === undefined) return <Waiting copy={copy} />;
  if (chain === null) return <Quiet>{t('chat.details.notThere')}</Quiet>;
  return (
    <ChainFlowTree
      rootId={chain.rootId}
      nodes={chain.nodes}
      compact
      reducedMotion={reducedMotion}
      onOpenConversation={id => openItem({
        kind: 'chat', id, title: chain.nodes.find(node => node.id === id)?.title ?? t('chat.details.helper'),
      })}
    />
  );
}
