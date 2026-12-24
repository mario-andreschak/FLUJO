import { useEffect, type RefObject } from 'react';
import { frameLoop, useDebouncedValue } from '@/frontend/hooks/timing';
import { rangesOf } from './findWords';
import { WRITING_PAUSE } from './useHits';
import './foundWords.css';

const NAME = 'talk-found';
const BLOCK = '[data-text-block]';
/** How far around what is visible the words are marked already, in heights of the view. */
const AROUND = '50%';

/** Marks the words where somebody can see them. Only blocks that come into view or change are looked through. */
function markWords(talk: Element, words: string): () => void {
  const marks = new Highlight();
  const marked = new Map<Element, readonly StaticRange[]>();
  const known = new Set<Element>();
  const changed = new Set<Element>();
  CSS.highlights.set(NAME, marks);

  const unmark = (block: Element) => {
    marked.get(block)?.forEach(range => marks.delete(range));
    marked.delete(block);
  };
  const mark = (block: Element) => {
    unmark(block);
    const ranges = rangesOf(words, block);
    ranges.forEach(range => marks.add(range));
    marked.set(block, ranges);
  };

  const view = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) (isIntersecting ? mark : unmark)(target);
  }, { scrollMargin: AROUND });
  const look = frameLoop(() => {
    const blocks = new Set(talk.querySelectorAll(BLOCK));
    for (const block of known) {
      if (blocks.has(block)) continue;
      view.unobserve(block);
      unmark(block);
      known.delete(block);
    }
    for (const block of blocks) {
      if (known.has(block)) continue;
      view.observe(block);
      known.add(block);
    }
    for (const block of changed) if (marked.has(block)) mark(block);
    changed.clear();
    return false;
  });
  const changes = new MutationObserver(records => {
    for (const { target } of records) {
      const block = (target instanceof Element ? target : target.parentElement)?.closest(BLOCK);
      if (block) changed.add(block);
    }
    look.start();
  });
  changes.observe(talk, { childList: true, subtree: true, characterData: true });
  look.start();

  return () => {
    look.stop();
    changes.disconnect();
    view.disconnect();
    CSS.highlights.delete(NAME);
  };
}

/** Marks the words in the talk while somebody looks for them, also in messages that load later. */
export function useMarkedWords(talk: RefObject<HTMLElement | null>, words: string) {
  const written = useDebouncedValue(words.trim(), WRITING_PAUSE);
  const wanted = words.trim() && written;
  useEffect(() => {
    if (!talk.current || !wanted || !globalThis.CSS?.highlights) return undefined;
    return markWords(talk.current, wanted);
  }, [talk, wanted]);
}
