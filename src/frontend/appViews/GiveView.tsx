'use client';

import { useState } from 'react';
import { List, ListItem, Stack } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import ChatBubbleOutlineRounded from '@mui/icons-material/ChatBubbleOutlineRounded';
import { NEW_CHAT } from '@/frontend/chat/store';
import { useChatActions } from '@/frontend/chat/store/react';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { ItemRow, SearchField, Sheet, TextBlock } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { useOpenChat } from '@/frontend/hooks/useOpenChat';
import { useReading } from '@/frontend/hooks/useReading';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime, sentence } from '@/frontend/utils/automationText';
import { chatTimeOf } from '@/shared/types/chatPage';
import { endGiving, give } from './giving';
import { useAppViews } from './useAppViews';
import { useViewName } from './useViewName';
import type { AppView, Giving } from './views';

const TYPING_MS = 250;

/** The person chooses which chat gets a view, and reads first what its app wants to say there. */
export default function GiveView({ view, giving }: { view: AppView; giving: Giving }) {
  const i18n = useI18n();
  const { t } = i18n;
  const name = useViewName()(view);
  const chats = useChatActions();
  const openChat = useOpenChat();
  const [search, setSearch] = useState('');
  const query = useDebouncedValue(search.trim(), TYPING_MS);
  const found = useReading('chats to give a view to', () => chats.findChats(query), ['chats'], query);
  const rows = found.value
    ?.filter(({ id, deletedAt }, index, all) => id !== view.chatId && deletedAt === undefined && all.findIndex(other => other.id === id) === index)
    .sort((left, right) => chatTimeOf(right) - chatTimeOf(left));
  const choose = (chatId: string) => {
    give(chats, chatId);
    openChat(chatId === NEW_CHAT ? undefined : chatId);
  };
  return (
    <Sheet open title={t('views.give.title', { view: name })} onClose={() => endGiving()}>
      <Stack spacing={2}>
        {giving.says.length > 0 && (
          <div>
            <p>{t('views.says', { view: name })}</p>
            {giving.says.map(({ text }, index) => <TextBlock key={index} text={text} scrolls />)}
          </div>
        )}
        <SearchField search={search} found={query === search.trim() ? rows?.length : undefined} onSearch={setSearch} />
        <List disablePadding>
          <ListItem disablePadding sx={{ display: 'block' }}>
            <ItemRow leading={<AddRounded />} primary={t('views.give.new')} onSelect={() => choose(NEW_CHAT)} />
          </ListItem>
          <Loaded from={{ ...found, value: rows }} failed={t('chat.automation.notRead')}>
            {chosen => chosen.length === 0 && query ? <p role="status">{t('views.give.none')}</p> : chosen.map(row => (
              <ListItem key={row.id} disablePadding sx={{ display: 'block' }}>
                <ItemRow
                  leading={<ChatBubbleOutlineRounded />}
                  primary={row.title}
                  secondary={sentence(dayAndTime(new Date(chatTimeOf(row)).toISOString(), serverNow(), i18n))}
                  onSelect={() => choose(row.id)}
                />
              </ListItem>
            ))}
          </Loaded>
        </List>
      </Stack>
    </Sheet>
  );
}
