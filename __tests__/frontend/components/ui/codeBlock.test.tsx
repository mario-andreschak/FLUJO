import { act, render, screen } from '@testing-library/react';
import { CodeBlock } from '@/frontend/components/ui/CodeBlock';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

/** A browser that says once that something is near, and paints when the test says so. */
function browser() {
  let tell: IntersectionObserverCallback = () => undefined;
  const near = new Set<Element>();
  const Observer = class {
    constructor(callback: IntersectionObserverCallback) { tell = callback; }
    observe(element: Element) { near.add(element); }
    unobserve(element: Element) { near.delete(element); }
  };
  const highlights = new Map<string, Set<{ startOffset: number; endOffset: number }>>();
  Object.assign(globalThis, {
    IntersectionObserver: Observer, Highlight: Set, StaticRange: class { constructor(range: object) { Object.assign(this, range); } }, CSS: { highlights },
  });
  return {
    comesNear: () => act(() => tell([...near].map(target => ({ target, isIntersecting: true })) as IntersectionObserverEntry[], null!)),
    painted: () => [...highlights.values()].reduce((sum, { size }) => sum + size, 0),
  };
}

it('never leaves code without its colours while it grows', () => {
  const { comesNear, painted } = browser();
  const at = (count: number) => <I18nProvider><CodeBlock language="ts" pieces={['const a = 1;\n'.repeat(count)]} /></I18nProvider>;
  const { rerender, unmount } = render(at(1));
  comesNear();
  expect(painted()).toBe(2);
  for (let count = 2; count < 20; count += 1) {
    rerender(at(count));
    expect(painted()).toBe(2 * count);
  }
  expect(screen.getByText('ts')).toBeInTheDocument();
  unmount();
  expect(painted()).toBe(0);
});
