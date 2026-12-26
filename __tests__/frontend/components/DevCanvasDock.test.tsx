import React, { useEffect, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DevCanvasDock from '@/frontend/components/Chat/DevCanvasDock';
import { stubMatchMedia } from '../../helpers/scrollStub';
import { emptyCanvasState, openCanvasApp, setActiveCanvasTab, updateCanvasApp } from '@/frontend/components/Chat/canvasState';

const mockEnded: string[] = [];
let mockStarts = 0;
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: function MockFrame({ uri, toolResultContent, onRegisterTeardown, onAvailableDisplayModes }: {
    uri: string; toolResultContent?: string; onRegisterTeardown: (key: string, end: (() => Promise<void>) | null) => void;
    onAvailableDisplayModes: (modes: string[]) => void;
  }) {
    const [start] = useState(() => ++mockStarts);
    const [tellModes] = useState(() => onAvailableDisplayModes);
    useEffect(() => tellModes(['pip', 'fullscreen']), [tellModes]);
    useEffect(() => {
      onRegisterTeardown(uri, async () => { mockEnded.push(uri); });
      return () => onRegisterTeardown(uri, null);
    }, [onRegisterTeardown, uri]);
    return <div data-testid={uri} data-start={start}>{toolResultContent}</div>;
  },
}));

const APPS = 40;
const manyApps = Array.from({ length: APPS }, (_, index) => index).reduce(
  (state, index) => openCanvasApp(state, { serverName: 'reports', uri: `ui://app/${index}`, resultContent: `result ${index}` }, index + 1),
  emptyCanvasState,
);

function Dock() {
  const [state, setState] = useState(manyApps);
  return <>
    <button type="button" onClick={() => setState(before => updateCanvasApp(before, { serverName: 'reports', uri: 'ui://app/0', resultContent: 'newer result' }))}>answer</button>
    <DevCanvasDock entries={state.order.map(key => state.entries[key])} activeKey={state.activeKey}
      onSelectTab={key => setState(before => setActiveCanvasTab(before, key))} onCloseTab={jest.fn()} />
  </>;
}

it('gives every app a tab, lets the ones out of sight rest beyond what the device holds, and starts them again with their last result', async () => {
  render(<Dock />);
  expect(screen.getAllByRole('tab')).toHaveLength(APPS);
  await waitFor(() => expect(screen.getAllByTestId(/^ui:/)).toHaveLength(16));
  expect(mockEnded).toHaveLength(APPS - 16);
  expect(new Set(mockEnded).size).toBe(APPS - 16);
  expect(screen.queryByTestId('ui://app/0')).toBeNull();
  const running = screen.getByTestId('ui://app/39').dataset.start;

  fireEvent.click(screen.getByRole('button', { name: 'answer' }));
  expect(screen.queryByTestId('ui://app/0')).toBeNull();
  const [first] = screen.getAllByRole('tab');
  expect(first).toHaveAccessibleName(/starts again with its last result/);
  fireEvent.click(first);
  expect(await screen.findByTestId('ui://app/0')).toHaveTextContent('newer result');
  expect(first).not.toHaveAccessibleName(/starts again/);
  await waitFor(() => expect(screen.getAllByTestId(/^ui:/)).toHaveLength(16));
  expect(screen.getByTestId('ui://app/39').dataset.start).toBe(running);
});

it('can be folded away on a phone, stays folded, and its apps go on', () => {
  stubMatchMedia(() => true);
  const { unmount } = render(<Dock />);
  const start = screen.getByTestId('ui://app/39').dataset.start;
  fireEvent.click(screen.getByRole('button', { name: 'Fold the view of the app away' }));
  expect(screen.getByTestId('ui://app/39')).not.toBeVisible();
  expect(screen.getByTestId('ui://app/39').dataset.start).toBe(start);
  unmount();
  render(<Dock />);
  expect(screen.getByTestId('ui://app/39')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Expand canvas' }));
  expect(screen.getByTestId('ui://app/39')).toBeVisible();
});

it('tells the frame around the pages when it fills the window', () => {
  const { container } = render(<Dock />);
  const filled = () => container.querySelector('[data-fullscreen="true"]');
  expect(filled()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Toggle canvas full screen' }));
  expect(filled()).toContainElement(screen.getAllByRole('tab')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Toggle canvas full screen' }));
  expect(filled()).toBeNull();
});
