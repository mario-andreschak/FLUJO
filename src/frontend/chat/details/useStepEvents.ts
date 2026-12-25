import { useEffect } from 'react';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { useChatActions } from '../store/react';

const tellsWhere = (event: ExecutionEvent) =>
  event.type !== 'model:delta' && ('node' in event || 'subflowId' in event || event.type === 'run:start');

/** What happened in the steps of this chat and its helpers since somebody looks, in order. */
export function useStepEvents(chatId: string): readonly ExecutionEvent[] {
  const { listen } = useChatActions();
  const [events, setEvents] = useKeyedState<readonly ExecutionEvent[]>(chatId, []);
  useEffect(() => listen(chatId, word => {
    const event = word?.type === 'chat' ? word.data.event : undefined;
    if (event && tellsWhere(event)) setEvents(known => [...known, event]);
  }), [listen, chatId, setEvents]);
  return events;
}
