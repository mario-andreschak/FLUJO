import { act, fireEvent, render, screen } from '@testing-library/react';
import AfterRestartSettings from '@/frontend/components/Settings/AfterRestartSettings';

let mockSettings: Record<string, unknown>;
const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    settings: mockSettings,
    updateSettings: (change: (now: unknown) => unknown) => mockUpdateSettings(change(mockSettings)),
  }),
}));

it('goes on with work after a restart until the person turns that off, and keeps other settings', async () => {
  mockSettings = { speech: { enabled: true } };
  render(<AfterRestartSettings />);
  const goOn = screen.getByRole('switch', { name: 'Go on with work after a restart' });
  expect(goOn).toBeChecked();
  await act(async () => { fireEvent.click(goOn); });
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({ speech: { enabled: true }, goOnAfterRestart: false });
});

it('stays off once it was turned off', () => {
  mockSettings = { goOnAfterRestart: false };
  render(<AfterRestartSettings />);
  expect(screen.getByRole('switch', { name: 'Go on with work after a restart' })).not.toBeChecked();
});
