import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useChatActions, useChatStore } from '../store/react';

/** What the helpers said whose steps are open in the talk. It is kept right as long as the talk is shown. */
export function useHelperTalks() {
  const { showBeside } = useChatActions();
  const [read, setRead] = useState<readonly string[]>([]);
  const shown = useRef(new Map<string, () => void>());
  const contents = useChatStore(({ chats }) => read.map(id => chats.get(id)));

  useEffect(() => {
    const { current } = shown;
    return () => {
      current.forEach(letGo => letGo());
      current.clear();
    };
  }, []);

  const onReadHelper = useCallback((chat: string) => {
    if (shown.current.has(chat)) return;
    shown.current.set(chat, showBeside(chat));
    setRead(before => before.includes(chat) ? before : [...before, chat]);
  }, [showBeside]);
  const helpers = useMemo(() => new Map(read.flatMap((id, index): Array<[string, readonly FlujoChatMessage[]]> => {
    const { setup, pages } = contents[index] ?? {};
    return setup && pages ? [[id, pages.flatMap(({ messages }) => messages)]] : [];
  })), [read, contents]);

  return { helpers, onReadHelper };
}
