import { useEffect, type RefObject } from 'react';
import { frameLoop } from '@/frontend/hooks/timing';
import { rangesOf } from './findWords';
import './foundWords.css';

const NAME = 'talk-found';

/** Marks the words in the talk while somebody looks for them, also in messages that load later. */
export function useMarkedWords(talk: RefObject<HTMLElement | null>, words: string) {
  useEffect(() => {
    const element = talk.current;
    const marks = globalThis.CSS?.highlights;
    if (!element || !marks || !words.trim()) return undefined;
    const mark = frameLoop(() => {
      marks.set(NAME, new Highlight(...rangesOf(words, element)));
      return false;
    });
    mark.start();
    const observer = new MutationObserver(() => mark.start());
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      mark.stop();
      marks.delete(NAME);
    };
  }, [talk, words]);
}
