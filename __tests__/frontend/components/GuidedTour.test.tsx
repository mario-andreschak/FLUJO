import { setImmediate } from 'node:timers';
import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { SetupServicesContext, type SetupServices } from '@/frontend/chat/setup/services';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import TourRows from '@/frontend/components/Help/TourRows';
import TourOverlay from '@/frontend/components/Tour/TourOverlay';
import { TOUR_STEPS } from '@/frontend/components/Tour/tourSteps';
import Sheet from '@/frontend/components/ui/Sheet';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { TourProvider } from '@/frontend/contexts/TourContext';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import { installChangeStream } from '../../helpers/changeStream';
import { waitUntil } from '../../helpers/waitFor';
import { newChatOf, standInServices } from '../chat/setup/standInServices';
import { StandInDevice, StandInNetwork, StandInServer } from '../chat/standInServer';
import { completeWindow } from './chatBox/boxWindow';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

const mockUseStorage = jest.fn();
const mockUpdateSettings = jest.fn(async () => {});
let mockPathname = '/docs';
let mockSearch = '';
let mockGoTo: (path: string) => void;
const mockRouter = { push: jest.fn((path: string) => mockGoTo(path)) };

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(mockSearch),
  useRouter: () => mockRouter,
}));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockUseStorage() }));

globalThis.setImmediate ??= setImmediate;
const wait = (reached: () => boolean) => waitUntil(async () => {
  await act(async () => {});
  return reached();
});

beforeAll(completeWindow);

function RealStartPage({ isNew = false, services }: { isNew?: boolean; services?: Partial<SetupServices> }) {
  const [{ installation, createStore }] = useState(() => {
    installChangeStream();
    const parts = { ...standInServices({ isNew }), ...services };
    const network = new StandInNetwork(new StandInServer());
    const device = new StandInDevice();
    return {
      installation: { newChat: newChatOf(parts), ...parts } satisfies SetupServices,
      createStore: () => createChatStore(network.api(), device.storage()),
    };
  });
  return (
    <SetupServicesContext value={installation}>
      <ChatStoreProvider create={createStore}>
        <ChatPage />
      </ChatStoreProvider>
    </SetupServicesContext>
  );
}

function App({ startReady = true, isNew = false, services }: { startReady?: boolean; isNew?: boolean; services?: Partial<SetupServices> }) {
  const [address, setAddress] = useState(`${window.location.pathname}${window.location.search}`);
  const [pathname, search = ''] = address.split('?');
  mockPathname = pathname;
  mockSearch = search;
  mockGoTo = next => {
    window.history.replaceState({}, '', next);
    setAddress(next);
  };
  return (
    <I18nProvider>
      <TourProvider>
        <main id="main-content" tabIndex={-1}>
          {mockPathname === '/docs' && <TourRows />}
          {mockPathname === '/' && startReady && <RealStartPage isNew={isNew} services={services} />}
          {mockPathname !== '/docs' && mockPathname !== '/' && <button type="button">On {mockPathname}</button>}
        </main>
        <TourOverlay />
      </TourProvider>
    </I18nProvider>
  );
}

function openAt(address: string) {
  window.history.replaceState({}, '', address);
  return render(<App />);
}

const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }));

const TABBABLE = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

function press(key: string, { shiftKey = false } = {}) {
  const active = (document.activeElement ?? document.body) as HTMLElement;
  const goesOn = fireEvent.keyDown(active, { key, shiftKey });
  if (!goesOn) return;
  if (key === 'Enter' && active.matches('button:not(:disabled), a[href]')) {
    fireEvent.click(active);
    return;
  }
  if (key !== 'Tab') return;
  const tabbable = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(place => place.tabIndex >= 0);
  const index = tabbable.indexOf(active);
  const nextPlace = tabbable[(index + (shiftKey ? -1 : 1) + tabbable.length) % tabbable.length];
  act(() => nextPlace?.focus());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUseStorage.mockReturnValue({
    settings: { ...createDefaultSettings(), onboarding: { completed: false } },
    globalEnvVars: {},
    updateSettings: mockUpdateSettings, isLoading: false, settingsHydrated: true,
  });
});

it('does not cover the page of somebody who opens FLUJO for the first time', () => {
  openAt('/');
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
});

it('starts in Help and opens the page of each step', async () => {
  openAt('/docs');
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  expect(await screen.findByText('Your AI models are always here')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/');
  next();
  await wait(() => window.location.pathname === '/models');
  expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
});

it('can be gone on with by keyboard and screen reader while a panel is open over the page', async () => {
  const page = (isOpen: boolean) => <><App /><Sheet side="left" open={isOpen} title="Column" onClose={() => {}}>Places</Sheet></>;
  window.history.replaceState({}, '', '/docs');
  const { rerender } = render(page(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  await screen.findByText('Your AI models are always here');
  await wait(() => document.activeElement === screen.getByRole('button', { name: 'Next' }));
  rerender(page(true));
  await act(async () => {});
  const button = screen.getByRole('button', { name: 'Next' });
  expect(screen.getByRole('dialog', { name: 'Column' })).toContainElement(button);
  expect(button).toHaveFocus();
  next();
  await wait(() => window.location.pathname === '/models');
});

it('ends when the person uses the control it points at, and does not pull them back', async () => {
  openAt('/docs');
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  await screen.findByText('Your AI models are always here');
  mockRouter.push.mockClear();
  act(() => mockGoTo('/models?add=1'));
  await wait(() => screen.queryByRole('button', { name: 'Next' }) === null);
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe('/models');
});

it('keeps the cursor on the tour when the start page appears afterwards, goes on with Enter and Back, and ends in the message box', async () => {
  window.history.replaceState({}, '', '/docs');
  const { rerender } = render(<App startReady={false} />);
  const startButton = screen.getByRole('button', { name: 'Start the tour' });
  act(() => startButton.focus());
  press('Enter');
  await wait(() => window.location.pathname === '/');

  rerender(<App startReady />);
  await wait(() => screen.queryByRole('button', { name: 'Who answers: Claude Sonnet' }) !== null);
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

  const firstDialog = screen.getByRole('dialog', { name: 'Your AI models are always here' });
  expect(firstDialog).toHaveAccessibleDescription('Open “AI models” whenever you want to add one or change something.');
  expect(firstDialog).not.toHaveAttribute('aria-modal');

  press('Enter');
  await wait(() => window.location.pathname === '/models');
  const secondDialog = screen.getByRole('dialog', { name: 'AI models' });
  expect(secondDialog).toHaveAccessibleDescription(/Every AI you use is in this list\./);
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

  press('Tab');
  expect(screen.getByRole('button', { name: 'Skip tour' })).toHaveFocus();
  press('Tab', { shiftKey: true });
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  press('Tab', { shiftKey: true });
  const backButton = screen.getByRole('button', { name: 'Back' });
  expect(backButton).toHaveFocus();
  press('Tab', { shiftKey: true });
  expect(screen.getByRole('button', { name: 'Close tour' })).toHaveFocus();
  press('Tab');
  expect(backButton).toHaveFocus();

  press('Enter');
  await wait(() => window.location.pathname === '/' && screen.queryByRole('button', { name: 'Who answers: Claude Sonnet' }) !== null);
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

  for (let step = 0; step < TOUR_STEPS.length - 1; step += 1) {
    press('Enter');
    const expected = TOUR_STEPS[step + 1].path;
    await wait(() => window.location.pathname === expected);
  }
  expect(screen.getByRole('button', { name: 'Finish' })).toHaveFocus();
  press('Enter');
  await wait(() => screen.queryByRole('dialog') === null);
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
});

it('lets the person click or Tab out of the tour, takes the cursor back at the next step, and ends in the page when it has no message box', async () => {
  window.history.replaceState({}, '', '/docs');
  render(<App isNew services={{ ais: async () => [] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  await wait(() => screen.queryByRole('button', { name: 'Who answers: Choose an AI' }) !== null);
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

  const box = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.pointerDown(box);
  fireEvent.mouseDown(box);
  act(() => box.focus());
  expect(box).toHaveFocus();

  next();
  await wait(() => window.location.pathname === '/models');
  expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();

  press('Tab');
  expect(screen.getByRole('button', { name: 'Skip tour' })).toHaveFocus();
  press('Tab');
  expect(screen.getByRole('button', { name: 'On /models' })).toHaveFocus();

  act(() => screen.getByRole('button', { name: 'Close tour' }).focus());
  press('Enter');
  await wait(() => screen.queryByRole('dialog') === null);
  expect(screen.getByRole('main')).toHaveFocus();
});
