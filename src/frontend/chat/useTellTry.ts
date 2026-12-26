import { useEffect } from 'react';
import { tellTry } from '@/frontend/utils/insideOtherPage';
import { useChatStore } from './store/react';

/** The page of an agent that is tried here marks the step that is at work. */
export function useTellTry(chat: string | undefined): void {
  const run = useChatStore(({ chats }) => chats.get(chat ?? '')?.run?.id);
  const step = useChatStore(({ chats }) => chats.get(chat ?? '')?.run?.at?.step);
  useEffect(() => tellTry({ chat, run, step }), [chat, run, step]);
}
