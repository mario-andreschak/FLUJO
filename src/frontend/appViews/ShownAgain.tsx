'use client';

import { useEffect } from 'react';
import { useChatActions } from '@/frontend/chat/store/react';
import { useReading } from '@/frontend/hooks/useReading';
import { mayWorkLater } from '@/frontend/services/personas/unsavedValues';
import { askAgain } from './asking';
import { viewOfResult } from './results';
import { isSide } from './sides';
import { changeView, isWaiting, type AppView } from './views';

/** After a reload a view begins with what it showed. Beside its chat the chat brings that, and everywhere else this does. */
export const isToBeShownAgain = (view: AppView): boolean => isWaiting(view) && !view.isResting && !view.working
  && (view.ask !== undefined || !(isSide(view.spot) && view.result?.chatId === view.chatId));

/** Nothing is drawn. */
export function ShownAgain({ view: { id, ask, result } }: { view: AppView }) {
  const { readMessages } = useChatActions();
  useEffect(() => { if (ask) void askAgain(id); }, [id, ask]);
  const { value, failure } = useReading(ask || !result ? null : `${result.chatId} ${result.messageId}`, async () => {
    const { messages } = await readMessages(result!.chatId, { around: result!.messageId, limit: 1 });
    return messages.find(message => message.id === result!.messageId) ?? null;
  });
  const refused = value === null || failure !== undefined && !mayWorkLater(failure);
  useEffect(() => {
    if (value && result) changeView(id, { shown: viewOfResult(result.chatId, value)?.shown, waits: false });
    else if (refused) changeView(id, { result: undefined, waits: false });
  }, [id, result, value, refused]);
  return null;
}
