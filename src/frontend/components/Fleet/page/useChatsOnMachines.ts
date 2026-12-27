import { useCallback, useMemo, useState } from 'react';
import groupBy from 'lodash/groupBy';
import { areChatsKnown } from '@/frontend/chat/store';
import { useChatStore } from '@/frontend/chat/store/react';
import { isWorkingChat, waitsForPerson } from '@/shared/chat/chatNews';
import { compareChats, type ConversationListItem } from '@/shared/types/chatPage';

const NOTHING: readonly ConversationListItem[] = [];

/** The chats the menu counts under "Needs you" and "Working", by the machine they are on. */
export function useChatsOnMachines(thisId: string | undefined) {
  const onTop = useChatStore((state) => state.onTop);
  const isKnownNow = useChatStore(areChatsKnown);
  const [isKnown, setIsKnown] = useState(isKnownNow);
  if (isKnownNow && !isKnown) setIsKnown(true);
  const waiting = useMemo(
    () => groupBy([...onTop.values()].filter(waitsForPerson).sort(compareChats), ({ elsewhere }) => elsewhere?.id ?? thisId),
    [onTop, thisId],
  );
  return {
    /** Stays so while the chats are read again. */
    isWaitingKnown: isKnown,
    waitingOn: useCallback((machineId: string) => waiting[machineId] ?? NOTHING, [waiting]),
    workingHere: useMemo(() => [...onTop.values()].filter(isWorkingChat).length, [onTop]),
  };
}
