'use client';

import { useState } from 'react';
import { Box } from '@mui/material';
import { sayAsked, sayWhyFailed } from '@/frontend/chat/list/rowFacts';
import { CutText, ItemRow, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { chatStateOf, type ConversationListItem } from '@/shared/types/chatPage';
import { clock } from './machineWords';

const AT_FIRST = 5;

/** The chats of a machine that wait for the person. Each one is answered in its chat, from here, where all of it stands. */
export default function NeedsYou({ chats }: { chats: readonly ConversationListItem[] }) {
  const words = useI18n();
  const { t } = words;
  const [isWhole, setIsWhole] = useState(false);
  if (!chats.length) return null;
  const knownAt = chats[0].elsewhere?.knownAt;
  return (
    <Section
      title={t('chat.list.state.needsYou')}
      description={knownAt !== undefined && t('machines.state.asOf', { time: clock(new Date(knownAt).toISOString(), words) })}
    >
      <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
        {(isWhole ? chats : chats.slice(0, AT_FIRST)).map((chat) => {
          const about = chatStateOf(chat) === 'failed' ? sayWhyFailed(chat, words, true) : sayAsked(chat, words);
          const name = nameOfRow(chat, t);
          return (
            <li key={chat.id}>
              <ItemRow primary={name || about} secondary={name && <CutText component="span" variant="inherit" lines={2}>{about}</CutText>} href={chatAddress(chat.id)} />
            </li>
          );
        })}
      </Box>
      {!isWhole && chats.length > AT_FIRST && (
        <QuietButton size="small" onClick={() => setIsWhole(true)}>{t('ui.showAll', { count: chats.length })}</QuietButton>
      )}
    </Section>
  );
}
