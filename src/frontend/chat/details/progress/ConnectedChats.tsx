'use client';

import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatHelper } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../../store/react';
import { LongList, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useServerCopy } from '../useServerCopy';
import { HelperCard, useNewestRows } from './Helpers';
import { useChangesOfHelpers } from './useHelpers';
import styles from './Progress.module.css';

interface BranchProps {
  chats: readonly ChatHelper[];
  opened: string;
  onChanged: () => void;
  says?: string;
}

function Branch({ chats, opened, onChanged, says }: BranchProps) {
  const { t } = useI18n();
  const newest = useNewestRows(chats);
  return (
    <LongList
      items={newest}
      render={chat => (
        <li key={chat.id} aria-current={chat.id === opened || undefined} className={styles.branch}>
          <HelperCard
            helper={chat}
            says={[says, chat.id === opened && t('chat.details.thisChat')].filter(Boolean).join(' · ')}
            onChanged={onChanged}
          />
          {chat.children.length > 0 && <Branch chats={chat.children} opened={opened} onChanged={onChanged} />}
        </li>
      )}
    />
  );
}

/** All chats that belong together, each with its helpers below it. */
export default function ConnectedChats({ chatId }: ItemProps) {
  const { t } = useI18n();
  const { readWithHelpers } = useChatActions();
  const main = useChatStore(state => state.rows.get(chatId)?.rootConversationId) ?? chatId;
  const read = useCallback(() => readWithHelpers(main), [readWithHelpers, main]);
  const copy = useServerCopy(read, `${useChangesOfHelpers(chatId)} ${useChangesOfHelpers(main)}`);
  return (
    <>
      <Waiting copy={copy} />
      {copy.value && <Branch chats={[copy.value]} opened={chatId} onChanged={copy.reload} says={t('chat.details.mainChat')} />}
    </>
  );
}
