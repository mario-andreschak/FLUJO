import { useEffect, useEffectEvent } from 'react';
import { useAppViews } from '@/frontend/appViews/useAppViews';
import { appViews } from '@/frontend/appViews/views';
import { isSomebody } from './setup/answerers';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';
import type { Start } from './useStart';

/**
 * What a view beside the page for a new chat says is the first message of that chat. What the person began to write stays in the box. When nobody
 * can answer yet, the words stand in the box and the person is asked who should.
 */
export function useWordsOfApp(start: Start, isStart: boolean): void {
  const { changeDraft, getState, startBeside } = useChatActions();
  const words = useAppViews(({ firstWords }) => isStart && !start.isLooking ? firstWords : undefined);
  const begin = useEffectEvent((text: string) => {
    appViews.setState({ firstWords: undefined });
    const { setup } = start.inHand;
    if (isSomebody(setup.answerer) && setup.answerer.kind !== 'meeting') {
      const { meeting: _ofAnotherKind, ...others } = setup;
      start.onStarted(startBeside({ text, setup: others }));
      return;
    }
    const written = getState().drafts.get(NEW_CHAT)?.text;
    changeDraft(NEW_CHAT, { text: written ? `${text}\n\n${written}` : text });
    if (!isSomebody(setup.answerer)) start.onNoAnswerer('before writing');
  });
  useEffect(() => { if (words !== undefined) begin(words); }, [words]);
}
