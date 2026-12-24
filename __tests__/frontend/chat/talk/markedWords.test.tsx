/** @jest-environment ./jest.environment.jsdom.cjs */
import { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { useMarkedWords } from '@/frontend/chat/talk/places/useMarkedWords';
import { settle } from '../chatWindow';

const highlights = new Map<string, Set<StaticRange>>();
let inView: (id: string, isIntersecting: boolean) => void;

beforeEach(() => {
  jest.useFakeTimers();
  highlights.clear();
  Object.assign(globalThis, {
    CSS: { highlights },
    Highlight: Set,
    IntersectionObserver: class {
      constructor(tell: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        inView = (id, isIntersecting) => tell([{ target: document.getElementById(id)!, isIntersecting }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});
afterEach(() => jest.useRealTimers());

function Talk({ words, texts }: { words: string; texts: Record<string, string> }) {
  const talk = useRef<HTMLDivElement>(null);
  useMarkedWords(talk, words);
  return (
    <div ref={talk}>
      {Object.entries(texts).map(([id, text]) => <p key={id} id={id} data-text-block="">{text}</p>)}
    </div>
  );
}

const wait = () => act(() => settle(500));
const marked = () => [...highlights.get('talk-found') ?? []].map(({ startContainer }) => startContainer.parentElement!.id);

it('marks the words only where they are seen, and looks again only at what changed', async () => {
  const texts = { a: 'a word', b: 'word and word', c: 'a word' };
  const { rerender, unmount } = render(<Talk words="word" texts={texts} />);
  await wait();
  expect(marked()).toEqual([]);
  act(() => { inView('a', true); inView('b', true); });
  expect(marked()).toEqual(['a', 'b', 'b']);
  const looked = jest.spyOn(document, 'createTreeWalker');
  rerender(<Talk words="word" texts={{ ...texts, b: 'one word', c: 'word word' }} />);
  await wait();
  expect(marked()).toEqual(['a', 'b']);
  expect(looked.mock.calls.map(([block]) => (block as Element).id)).toEqual(['b']);
  act(() => inView('a', false));
  expect(marked()).toEqual(['b']);
  rerender(<Talk words="" texts={texts} />);
  await wait();
  expect(highlights.has('talk-found')).toBe(false);
  unmount();
});
