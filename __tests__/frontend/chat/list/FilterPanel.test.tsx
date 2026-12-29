/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FilterPanel } from '@/frontend/chat/list/FilterPanel';
import { useListView } from '@/frontend/chat/list/listView';
import { useChatStore } from '@/frontend/chat/store/react';
import { showPart } from '../setup/setupPage';
import { StandInServer } from '../standInServer';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

beforeAll(letTheBrowserMeasure);

function ShownList() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const view = useListView();
  const titles = useChatStore(({ list: { order }, rows }) => order.map(id => rows.get(id)?.title ?? id));
  return (
    <>
      <button type="button" onClick={event => setAnchor(event.currentTarget)}>More for the chat list</button>
      <FilterPanel anchor={anchor} view={view} onClose={() => setAnchor(null)} />
      <ul>{titles.map(title => <li key={title}>{title}</li>)}</ul>
    </>
  );
}

test('the filter panel moves back into a 720px window when its choices arrive and filters by From and To dates', async () => {
  const resizeListeners = new Map<Element, ResizeObserverCallback>();
  global.ResizeObserver = class {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      resizeListeners.set(target, this.callback);
    }
    unobserve(target: Element) {
      resizeListeners.delete(target);
    }
    disconnect() {
      for (const [key, cb] of resizeListeners.entries()) {
        if (cb === this.callback) resizeListeners.delete(key);
      }
    }
  };

  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 720 });

  const offsetHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') {
        return this.querySelectorAll('select').length > 4 ? 660 : 380;
      }
      return 36;
    },
  });

  try {
    const server = new StandInServer();
    server.addChat({
      id: 'old-note',
      title: 'Older note',
      updatedAt: new Date('2026-12-10T12:00').getTime(),
    });
    server.changeRow('old-note', {
      agentName: 'Weekly report',
      ai: 'Claude',
      machine: 'Studio',
      folder: { path: '/work/notes', name: 'notes' },
    });
    server.addChat({
      id: 'monday-summary',
      title: 'Monday summary',
      updatedAt: new Date('2026-12-20T12:00').getTime(),
    });

    await showPart(<ShownList />, { server });
    await screen.findByText('Monday summary');
    expect(screen.getByText('Older note')).toBeInTheDocument();

    const moreButton = screen.getByRole('button', { name: 'More for the chat list' });
    moreButton.getBoundingClientRect = () => ({
      x: 16,
      y: 56,
      top: 56,
      bottom: 92,
      left: 16,
      right: 48,
      width: 32,
      height: 36,
      toJSON: () => ({}),
    });

    fireEvent.click(moreButton);

    const dialog = await screen.findByRole('dialog', { name: 'Filter and group' });
    expect(dialog.style.top).toBe('92px');
    await within(dialog).findByLabelText('Folder');

    act(() => {
      for (const [target, callback] of resizeListeners.entries()) {
        if (dialog.contains(target)) {
          callback([], {} as ResizeObserver);
        }
      }
    });

    await waitFor(() => {
      const top = Number.parseFloat(dialog.style.top);
      expect(Number.isFinite(top)).toBe(true);
      expect(top).toBeLessThan(92);
      expect(top + dialog.offsetHeight).toBeLessThanOrEqual(720 - 16);
    });

    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '2026-12-15' } });
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2026-12-25' } });

    await waitFor(() => expect(screen.queryByText('Older note')).not.toBeInTheDocument());
    expect(screen.getByText('Monday summary')).toBeInTheDocument();
  } finally {
    if (offsetHeightDescriptor) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDescriptor);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
    }
  }
});
