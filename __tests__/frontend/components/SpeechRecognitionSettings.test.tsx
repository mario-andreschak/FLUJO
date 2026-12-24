/**
 * Settings → Speaking instead of typing picks a transcription model by itself. It must
 * wait for the saved settings: picking one while only the defaults are known
 * saved the defaults over every other choice, such as Folder access (#1492).
 */
import { act, render, screen, waitFor } from '@testing-library/react';

const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
const mockLoad = jest.fn();
let mockStorage: { settings: Record<string, unknown>; settingsHydrated: boolean };

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ ...mockStorage, updateSettings: (change: (now: unknown) => unknown) => mockUpdateSettings(change(mockStorage.settings)) }),
}));
jest.mock('@/frontend/services/model', () => ({
  modelService: { tryLoadModels: () => mockLoad() },
}));

import SpeechRecognitionSettings from '@/frontend/components/Settings/SpeechRecognitionSettings';

const DEFAULTS = { speech: { enabled: true } };
const SAVED = { speech: { enabled: true }, mcp: { folderAccess: 'off' } };

beforeEach(() => {
  mockUpdateSettings.mockClear();
  mockLoad.mockResolvedValue([{ id: 'local-model', name: 'local', provider: 'openai' }]);
});

it('does not save anything before the saved settings have loaded', async () => {
  mockStorage = { settings: DEFAULTS, settingsHydrated: false };
  const view = render(<SpeechRecognitionSettings />);
  await act(async () => undefined);
  expect(view.getByRole('switch', { name: 'Show the microphone at the message box' })).toBeChecked();
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});

it('picks a model on top of the saved settings once they have loaded', async () => {
  mockStorage = { settings: SAVED, settingsHydrated: true };
  render(<SpeechRecognitionSettings />);
  await waitFor(() => expect(mockUpdateSettings).toHaveBeenCalledWith({
    ...SAVED,
    speech: { enabled: true, transcriptionModelId: 'local-model' },
  }));
});

it('leads to the AI models when none of them understands speech', async () => {
  mockLoad.mockResolvedValue([{ id: 'claude', name: 'Claude', provider: 'anthropic', adapter: 'anthropic' }]);
  mockStorage = { settings: SAVED, settingsHydrated: true };
  render(<SpeechRecognitionSettings />);
  expect(await screen.findByRole('link', { name: 'Add an AI model' })).toHaveAttribute('href', '/models?add=1');
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});
