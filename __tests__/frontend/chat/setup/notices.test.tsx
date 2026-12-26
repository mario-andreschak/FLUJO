/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { CountingNotice, Notices } from '@/frontend/chat/setup/Notices';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { SetupServices } from '@/frontend/chat/setup/services';
import StorageContext from '@/frontend/contexts/StorageContext';
import type { Settings } from '@/shared/types/storage';
import { showPart } from './setupPage';

let mockIsTourOpen = false;
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => ({ isActive: mockIsTourOpen }) }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => 'FLUJO counts once a day' }));
jest.mock('@/frontend/components/NewVersion/NewVersionNotice', () => ({ __esModule: true, default: () => 'FLUJO 9 is there' }));

type InstallationValue = ComponentProps<typeof StorageContext.Provider>['value'];

/** An installation that keeps its settings while the test runs. */
function Installation({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState({} as Settings);
  const value = { globalEnvVars: {}, settings, settingsHydrated: true, updateSettings: async change => setSettings(change) } as InstallationValue;
  return <StorageContext.Provider value={value}>{children}</StorageContext.Provider>;
}

const show = (services: Partial<SetupServices>) => showPart(<Installation><Notices /></Installation>, { services });

beforeEach(() => { mockIsTourOpen = false; });

test('says nothing when nothing is to say', async () => {
  await show({});
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('does not tell about the counting before the first chat', async () => {
  await show({});
  expect(screen.queryByText(/FLUJO counts/)).not.toBeInTheDocument();
});

test.each([true, false])('tells about the counting and a new version only without a tour (%s)', async isTourOpen => {
  mockIsTourOpen = isTourOpen;
  await showPart(<><CountingNotice /><Notices /></>);
  expect(screen.queryAllByText(/FLUJO counts/)).toHaveLength(isTourOpen ? 0 : 1);
  expect(screen.queryAllByText(/FLUJO 9 is there/)).toHaveLength(isTourOpen ? 0 : 1);
});

test('says that the saved keys have no password, and leads to where one is set', async () => {
  await show({ keysHaveNoPassword: async () => true });
  expect(await screen.findByText(/^Your saved keys have no password yet/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Set a password' })).toHaveAttribute('href', '/settings?section=encryption');
  fireEvent.click(screen.getByRole('button', { name: 'Leave it as it is' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('says nothing to a person who could settle none of it', async () => {
  const [here] = knownWorkspaces.get();
  const services = { keysHaveNoPassword: async () => true };
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  await showPart(<Installation><CountingNotice /><Notices /></Installation>, { services });
  expect(document.body).toHaveTextContent(/^$/);
  act(() => knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run', 'admin'] }]));
  expect(await screen.findByRole('link', { name: 'Set a password' })).toBeInTheDocument();
  expect(screen.queryByText(/FLUJO counts/)).not.toBeInTheDocument();
  act(() => knownWorkspaces.set([here]));
  expect(await screen.findByText(/FLUJO counts/)).toBeInTheDocument();
});
