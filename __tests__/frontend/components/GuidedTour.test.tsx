import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TourRows from '@/frontend/components/Help/TourRows';
import TourOverlay from '@/frontend/components/Tour/TourOverlay';
import Sheet from '@/frontend/components/ui/Sheet';
import { TourProvider } from '@/frontend/contexts/TourContext';
import { createDefaultSettings } from '@/shared/config/defaultSettings';

const mockUseStorage = jest.fn();
const mockUpdateSettings = jest.fn(async () => {});
let mockPathname = '/docs';
let mockGoTo: (path: string) => void;
const mockRouter = { push: jest.fn((path: string) => mockGoTo(path)) };

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => mockRouter,
}));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockUseStorage() }));

function App() {
  const [address, setAddress] = useState(window.location.pathname);
  mockPathname = address.split('?')[0];
  mockGoTo = next => {
    window.history.replaceState({}, '', next);
    setAddress(next);
  };
  return <TourProvider>{mockPathname === '/docs' && <TourRows />}<TourOverlay /></TourProvider>;
}

function openAt(address: string) {
  window.history.replaceState({}, '', address);
  render(<App />);
}

const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }));

beforeEach(() => {
  jest.clearAllMocks();
  mockUseStorage.mockReturnValue({
    settings: { ...createDefaultSettings(), onboarding: { completed: false } },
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
  await waitFor(() => expect(window.location.pathname).toBe('/models'));
  expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
});

it('can be gone on with by keyboard and screen reader while a panel is open over the page', async () => {
  const page = (isOpen: boolean) => <><App /><Sheet side="left" open={isOpen} title="Column" onClose={() => {}}>Places</Sheet></>;
  window.history.replaceState({}, '', '/docs');
  const { rerender } = render(page(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  await screen.findByText('Your AI models are always here');
  rerender(page(true));
  const button = screen.getByRole('button', { name: 'Next' });
  act(() => button.focus());
  expect(button).toHaveFocus();
  next();
  await waitFor(() => expect(window.location.pathname).toBe('/models'));
});

it('ends when the person uses the control it points at, and does not pull them back', async () => {
  openAt('/docs');
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  await screen.findByText('Your AI models are always here');
  mockRouter.push.mockClear();
  act(() => mockGoTo('/models?add=1'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Next' })).toBeNull());
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe('/models');
});
