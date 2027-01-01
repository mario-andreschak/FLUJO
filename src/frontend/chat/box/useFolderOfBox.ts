'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';

/** What was typed behind words that are sent now. Words that were changed stay whole. */
export const behind = (words: string, typed: string) => typed.startsWith(words) ? typed.slice(words.length).trimStart() : typed;

/** While Git makes the folder of this chat, its message waits in the box. */
export function useFolderOfBox(box: string) {
  const { changeDraft, folderWork, getState } = useChatActions();
  const work = useChatStore(({ folders }) => folders.get(box));
  const [due, setDue] = useState<{ box: string; words: string }>();
  const shown = useRef<string>(undefined);
  useEffect(() => {
    shown.current = box;
    return () => { shown.current = undefined; };
  }, [box]);

  /** Sends the words as they stood in the box. What was typed since stays, unless the box was emptied: then nothing goes. */
  const sendAs = (words: string, send: () => string | undefined) => {
    const written = getState().drafts.get(box);
    if (!written || (!written.text.trim() && !written.files.length)) return;
    const typed = behind(words, written.text);
    if (typed) changeDraft(box, { text: words });
    const chat = send();
    if (!typed) return;
    const isSent = getState().drafts.get(box)?.text !== words;
    changeDraft(chat ?? box, { text: isSent ? typed : written.text });
  };

  return {
    work,
    /** These words waited for the folder, and it is there. */
    due: due?.box === box ? due : undefined,
    sendAs,
    /** Says whether the words have to wait. `sendFromAway` sends them when something else is shown by then. */
    wait: (words: string, sendFromAway?: (folder: ChatSetup['folder']) => string) => folderWork.wait(box, folder => {
      if (shown.current === box) setDue({ box, words });
      else if (sendFromAway) sendAs(words, () => sendFromAway(folder));
    }),
  };
}
