'use client';

import { useEffect, useState } from 'react';
import { MenuItem, TextField } from '@mui/material';
import McpAppFrame from '@/frontend/components/Chat/McpAppFrame';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { messageOf } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { Quiet } from './pieces';
import { useDetails } from './place';
import type { PartProps } from './types';
import styles from './Apps.module.css';

/** The message of an app view. Once it is known it stays, also when its page of the talk is not kept any more. */
function useMessage(chatId: string, messageId: string): FlujoChatMessage | undefined {
  const { readAround } = useChatActions();
  const isRead = useChatStore(state => state.chats.get(chatId)?.setup !== undefined);
  const known = useChatStore(state => messageOf(state, chatId, messageId));
  const [kept, setKept] = useState(known);
  if (known && known !== kept) setKept(known);
  const isMissing = isRead && !kept;
  useEffect(() => {
    if (isMissing) void readAround(chatId, messageId);
  }, [isMissing, readAround, chatId, messageId]);
  return known ?? kept;
}

const words = (content: FlujoChatMessage['content']) =>
  typeof content === 'string' ? content : JSON.stringify(content ?? '');

function AppView({ chatId, messageId, talk, isShown, onClose }: PartProps & {
  messageId: string;
  isShown: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const message = useMessage(chatId, messageId);
  return (
    <div className={styles.app} hidden={!isShown}>
      {message?.ui
        ? (
            <McpAppFrame
              docked
              visible={isShown}
              hostDisplayMode="pip"
              conversationId={chatId}
              serverName={message.ui.serverName}
              uri={message.ui.uri}
              toolName={message.ui.toolName}
              toolArgs={message.ui.toolArgs}
              toolResultContent={words(message.content)}
              toolOwnerScope={message.ui.toolOwnerScope}
              toolCancelledReason={message.ui.cancelledReason}
              toolIsError={message.ui.isError}
              toolUpdateId={messageId}
              onAppMessage={talk.onAppMessage}
              onRequestClose={onClose}
            />
          )
        : <Quiet>{t('chat.details.loading')}</Quiet>}
    </div>
  );
}

function NameOfApp({ chatId, messageId }: { chatId: string; messageId: string }) {
  const ui = useMessage(chatId, messageId)?.ui;
  return ui?.toolName ? `${ui.serverName}: ${ui.toolName}` : ui?.serverName ?? messageId;
}

/** App views that are opened large. All of them stay alive while one is shown, so nothing in them is lost. */
export default function Apps({ chatId, talk }: PartProps) {
  const { t } = useI18n();
  const { isOpen, part, apps, shownApp = apps.at(-1), showApp, closeApp } = useDetails();
  const isShown = isOpen && part === 'apps';
  return (
    <div className={styles.apps}>
      <div className={styles.bar}>
        {apps.length > 1 && (
          <TextField
            select
            size="small"
            label={t('chat.details.apps.shown')}
            value={shownApp}
            onChange={event => showApp(event.target.value)}
            className={styles.choice}
          >
            {apps.map(id => <MenuItem key={id} value={id}><NameOfApp chatId={chatId} messageId={id} /></MenuItem>)}
          </TextField>
        )}
        <QuietButton size="small" onClick={() => shownApp && closeApp(shownApp)}>{t('chat.details.apps.close')}</QuietButton>
      </div>
      {apps.map(id => (
        <AppView
          key={id}
          chatId={chatId}
          talk={talk}
          messageId={id}
          isShown={isShown && id === shownApp}
          onClose={() => closeApp(id)}
        />
      ))}
    </div>
  );
}
