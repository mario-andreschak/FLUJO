'use client';

import { useCallback, useRef } from 'react';
import { MenuItem, TextField } from '@mui/material';
import { McpAppFrame } from '@/frontend/components/Chat/lazyAppFrame';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatWord } from '../store';
import { useAppVoice, useChatActions } from '../store/react';
import { Quiet, Waiting } from './pieces';
import { appKey, useDetails, type OpenedApp } from './place';
import type { PartProps } from './types';
import { useLiveCopy, type ServerCopy } from './useServerCopy';
import styles from './Apps.module.css';

const isOf = ({ ui }: FlujoChatMessage, app: Pick<OpenedApp, 'serverName' | 'uri'>) =>
  ui !== undefined && appKey(ui) === appKey(app);

function withResult(message: FlujoChatMessage | null, word: ChatWord): FlujoChatMessage | null {
  const event = word.type === 'chat' ? word.data.event : undefined;
  return event?.type === 'message' && !event.depth && message?.ui && isOf(event.message, message.ui) ? event.message : message;
}

/** The newest result of this app, or null when it is gone. The talk may be elsewhere, and its pages stay as they are. */
function useNewestResult(chatId: string, { serverName, uri, messageId }: OpenedApp): ServerCopy<FlujoChatMessage | null> {
  const { getState, readMessages } = useChatActions();
  const read = useCallback(async (known: FlujoChatMessage | null | undefined) => {
    const loaded = getState().chats.get(chatId)?.pages.flatMap(({ messages }) => messages) ?? [];
    const newest = loaded.findLast(message => isOf(message, { serverName, uri }));
    if (newest && newest.timestamp >= (known?.timestamp ?? 0)) return newest;
    const stillThere = async (wanted: string) =>
      (await readMessages(chatId, { around: wanted, limit: 1 })).messages.find(({ id }) => id === wanted);
    return (known && await stillThere(known.id)) ?? newest ?? await stillThere(messageId) ?? null;
  }, [getState, readMessages, chatId, serverName, uri, messageId]);
  return useLiveCopy(chatId, read, withResult).copy;
}

const words = (content: FlujoChatMessage['content']) =>
  typeof content === 'string' ? content : JSON.stringify(content ?? '');

function AppView({ chatId, app, isShown, onClose, onRegisterTeardown }: {
  chatId: string;
  app: OpenedApp;
  isShown: boolean;
  onClose: () => void;
  onRegisterTeardown: (key: string, teardown: (() => Promise<void>) | null) => void;
}) {
  const { t } = useI18n();
  const voice = useAppVoice(chatId);
  const copy = useNewestResult(chatId, app);
  const message = copy.value;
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
              toolUpdateId={message.id}
              {...voice}
              onRegisterTeardown={onRegisterTeardown}
              onRequestClose={onClose}
            />
          )
        : <Waiting copy={copy} />}
      {message === null && <Quiet>{t('chat.details.notThere')}</Quiet>}
    </div>
  );
}

const nameIn = (apps: readonly OpenedApp[]) => ({ serverName, toolName }: OpenedApp) =>
  toolName && apps.filter(other => other.serverName === serverName).length > 1 ? `${serverName}: ${toolName}` : serverName;

/** App views that are opened large. All of them stay alive while one is shown, so nothing in them is lost. */
export default function Apps({ chatId }: Pick<PartProps, 'chatId'>) {
  const { t } = useI18n();
  const { isOpen, part, apps, shownApp, showApp, closeApp } = useDetails();
  const shown = apps.find(app => appKey(app) === shownApp) ?? apps.at(-1);
  const isShown = isOpen && part === 'apps';
  const teardowns = useRef(new Map<string, () => Promise<void>>());
  const onRegisterTeardown = useCallback((key: string, teardown: (() => Promise<void>) | null) => {
    if (teardown) teardowns.current.set(key, teardown);
    else teardowns.current.delete(key);
  }, []);
  /** The app gets a moment to put away its work. */
  const close = async (key: string) => {
    await teardowns.current.get(key)?.().catch(() => undefined);
    closeApp(key);
  };
  return (
    <div className={styles.apps}>
      <div className={styles.bar}>
        {shown && apps.length > 1 && (
          <TextField
            select
            size="small"
            label={t('chat.details.apps.shown')}
            value={appKey(shown)}
            onChange={event => showApp(event.target.value)}
            className={styles.choice}
          >
            {apps.map(app => <MenuItem key={appKey(app)} value={appKey(app)}>{nameIn(apps)(app)}</MenuItem>)}
          </TextField>
        )}
        {shown && <QuietButton size="small" onClick={() => void close(appKey(shown))}>{t('chat.details.apps.close')}</QuietButton>}
      </div>
      {apps.map(app => (
        <AppView
          key={appKey(app)}
          chatId={chatId}
          app={app}
          isShown={isShown && app === shown}
          onClose={() => void close(appKey(app))}
          onRegisterTeardown={onRegisterTeardown}
        />
      ))}
    </div>
  );
}
