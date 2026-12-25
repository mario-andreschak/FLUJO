/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Notices } from '@/frontend/chat/setup/Notices';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { heldAnswer, showPart } from './setupPage';

let mockLooksAtStart = true;
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: { update: { checkOnStartup: mockLooksAtStart } }, settingsHydrated: true }),
}));
let mockIsTourOpen = false;
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => ({ isActive: mockIsTourOpen }) }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => 'FLUJO counts once a day' }));

const show = (services: Partial<SetupServices>) => showPart(<Notices />, { services });

beforeEach(() => {
  mockLooksAtStart = true;
  mockIsTourOpen = false;
});

test('says nothing when nothing is to say', async () => {
  await show({});
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([true, false])('tells about the counting only without a tour (%s)', async isTourOpen => {
  mockIsTourOpen = isTourOpen;
  await show({});
  expect(screen.queryAllByText(/^FLUJO counts/)).toHaveLength(isTourOpen ? 0 : 1);
});

test('says that the saved keys have no password, and leads to where one is set', async () => {
  await show({ keysHaveNoPassword: async () => true });
  expect(await screen.findByText(/^Your saved keys have no password yet/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Set a password' })).toHaveAttribute('href', '/settings?section=encryption');
});

test('a new version is one press, and the line stays until FLUJO is back', async () => {
  const update = heldAnswer<boolean>();
  await show({ updateIsReady: async () => true, update: () => update.answer });
  fireEvent.click(await screen.findByRole('button', { name: 'Update now' }));
  await update.give(true);
  expect(await screen.findByText(/^FLUJO is updating and comes back by itself/)).toBeInTheDocument();
});

test('an update that did not work says so and can be tried again', async () => {
  let tries = 0;
  await show({
    updateIsReady: async () => true,
    async update() {
      tries += 1;
      if (tries === 1) throw new Error('No room');
      return false;
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Update now' }));
  expect(await screen.findByText(/^The update did not work/)).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Update now' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('who does not want FLUJO to look for updates at the start is not told of one', async () => {
  mockLooksAtStart = false;
  const updateIsReady = jest.fn(async () => true);
  await show({ updateIsReady });
  expect(updateIsReady).not.toHaveBeenCalled();
});
