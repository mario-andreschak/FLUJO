import React from 'react';
import { render, screen } from '@testing-library/react';
import { AskFlujoProvider, useAskFlujo } from '@/frontend/contexts/AskFlujoContext';

jest.mock('next/navigation', () => ({ usePathname: () => '/docs' }));

let read: ReturnType<typeof useAskFlujo>['getPageContext'];
function Page({ text }: { text: string }) {
  const { getPageContext } = useAskFlujo();
  React.useEffect(() => { read = getPageContext; }, [getPageContext]);
  return (
    <main id="main-content" ref={(main) => { if (main) Object.defineProperty(main, 'innerText', { value: text, configurable: true }); }}>
      {Array.from({ length: 120 }, (_, index) => <h2 key={index}>{`Part ${index}`}</h2>)}
    </main>
  );
}

it('gives Ask FLUJO the whole text and every heading of a long page', () => {
  const text = `${'long page '.repeat(30_000)}the end`;
  render(<AskFlujoProvider><Page text={text} /></AskFlujoProvider>);
  expect(screen.getAllByRole('heading')).toHaveLength(120);
  const { visibleText, headings } = read().data as { visibleText: string; headings: string[] };
  expect(visibleText).toBe(text);
  expect(headings).toHaveLength(120);
});
