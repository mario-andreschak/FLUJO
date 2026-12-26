import { useEffect } from 'react';
import { tellTry } from '@/frontend/utils/insideOtherPage';
import { stateOfChat } from './store';
import { useChatStore } from './store/react';

/** The page of an agent that is tried here marks the step that is at work. */
export function useTellTry(chat: string | undefined): void {
  const run = useChatStore(({ chats }) => chats.get(chat ?? '')?.run?.id);
  const step = useChatStore(({ chats }) => chats.get(chat ?? '')?.run?.at?.step);
  const waitsForPerson = useChatStore(state => chat !== undefined && stateOfChat(state, chat) === 'needs-you');
  useEffect(() => tellTry({ chat, run, ...(step ? { atWork: { step, waitsForPerson } } : {}) }), [chat, run, step, waitsForPerson]);
}
