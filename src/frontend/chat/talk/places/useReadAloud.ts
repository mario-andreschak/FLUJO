import { useCallback, useEffect, useState } from 'react';
import { spoken } from '../announcements';

export const canReadAloud = () => 'speechSynthesis' in globalThis;

/** One message at a time, with the voice of this device. */
export function useReadAloud() {
  const [messageId, setMessageId] = useState<string>();
  const stop = useCallback(() => {
    if (canReadAloud()) speechSynthesis.cancel();
    setMessageId(undefined);
  }, []);
  const read = useCallback((id: string, text: string) => {
    speechSynthesis.cancel();
    const words = new SpeechSynthesisUtterance(spoken(text));
    const isOver = () => setMessageId(now => now === id ? undefined : now);
    words.onend = isOver;
    words.onerror = isOver;
    speechSynthesis.speak(words);
    setMessageId(id);
  }, []);
  useEffect(() => stop, [stop]);
  return { messageId, read, stop };
}
