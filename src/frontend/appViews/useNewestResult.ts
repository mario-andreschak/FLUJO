'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLiveCopy } from '@/frontend/chat/details/useServerCopy';
import type { ChatWord } from '@/frontend/chat/store';
import { useChatActions } from '@/frontend/chat/store/react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { boxes } from './boxes';
import { viewOfResult } from './results';
import { takeNewer } from './sides';
import { changeView, isSameApp, viewOf, type AppView } from './views';

const isPersonIn = (id: string) => boxes.getState().get(id)?.element.contains(document.activeElement) ?? false;

/** The result a view shows. Nothing as long as none came since it stands beside this chat. */
interface Newest {
  message?: FlujoChatMessage;
  /** The chat went back, and nothing of this app is left in it. */
  isGone?: boolean;
}

/**
 * A view beside its chat shows the newest result of its app there, and goes back with the chat. The talk may be elsewhere,
 * and its pages stay as they are. After a reload the view begins with the result it had.
 */
export function useNewestResult({ id, serverName, uri, result, since = 0 }: AppView, chatId: string): void {
  const { getState, readMessages } = useChatActions();
  const [first] = useState({ messageId: result?.chatId === chatId ? result.messageId : undefined, since });
  const isOfApp = useCallback(({ ui }: FlujoChatMessage) => ui !== undefined && isSameApp(ui, { serverName, uri }), [serverName, uri]);

  const read = useCallback(async (known: Newest | undefined): Promise<Newest> => {
    const loaded = getState().chats.get(chatId)?.pages.flatMap(({ messages }) => messages) ?? [];
    const newest = loaded.findLast(message => isOfApp(message) && message.timestamp > first.since);
    if (newest && newest.timestamp >= (known?.message?.timestamp ?? 0)) return { message: newest };
    const had = known?.message?.id ?? first.messageId;
    if (had === undefined) return {};
    const isHad = (message: FlujoChatMessage) => message.id === had;
    const isShown = loaded.find(isHad);
    if (isShown || !known && viewOf(id)?.shown) return { message: isShown };
    const message = (await readMessages(chatId, { around: had, limit: 1 })).messages.find(isHad) ?? loaded.findLast(isOfApp);
    return message ? { message } : { isGone: true };
  }, [getState, readMessages, chatId, id, isOfApp, first]);
  const withWord = useCallback((known: Newest, word: ChatWord): Newest => {
    const event = word.type === 'chat' ? word.data.event : undefined;
    if (event?.type !== 'message' || event.depth || !isOfApp(event.message)) return known;
    return event.message.timestamp >= (known.message?.timestamp ?? first.since) ? { message: event.message } : known;
  }, [isOfApp, first]);

  const { value, refused } = useLiveCopy(chatId, read, withWord).copy;
  useEffect(() => {
    const view = viewOf(id);
    const message = value?.message;
    if (!view || message && view.shown && message.id === view.result?.messageId) return;
    const newer = message && viewOfResult(chatId, message);
    if (newer) takeNewer(id, { shown: newer.shown, result: newer.result, since: newer.since }, view.shown !== undefined && isPersonIn(id));
    else if (view.result && (value?.isGone || refused && !view.shown)) changeView(id, { result: undefined, waits: false });
  }, [id, chatId, value, refused]);
}
