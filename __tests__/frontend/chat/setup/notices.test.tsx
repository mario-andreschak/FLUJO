/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { screen } from '@testing-library/react';
import { CountingNotice, Notices } from '@/frontend/chat/setup/Notices';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { showPart } from './setupPage';

let mockIsTourOpen = false;
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => ({ isActive: mockIsTourOpen }) }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => 'FLUJO counts once a day' }));
jest.mock('@/frontend/components/NewVersion/NewVersionNotice', () => ({ __esModule: true, default: () => 'FLUJO 9 is there' }));

const show = (services: Partial<SetupServices>) => showPart(<Notices />, { services });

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
});
