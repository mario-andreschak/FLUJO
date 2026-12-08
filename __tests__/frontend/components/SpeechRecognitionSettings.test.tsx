/**
 * Settings → Speech recognition picks a transcription model by itself. It must
 * wait for the saved settings: picking one while only the defaults are known
 * saved the defaults over every other choice, such as Folder access (#1492).
 */
import { render, waitFor } from '@testing-library/react';

const mockUpdateSettings = jest.fn();
let mockStorage: { settings: Record<string, unknown>; settingsHydrated: boolean };

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ ...mockStorage, updateSettings: mockUpdateSettings }),
}));
jest.mock('@/frontend/services/model', () => ({
  modelService: { loadModels: jest.fn(async () => [{ id: 'local-model', name: 'local', provider: 'openai' }]) },
}));

import SpeechRecognitionSettings from '@/frontend/components/Settings/SpeechRecognitionSettings';

const DEFAULTS = { speech: { enabled: true } };
const SAVED = { speech: { enabled: true }, mcp: { folderAccess: 'off' } };

beforeEach(() => mockUpdateSettings.mockReset());

it('does not save anything before the saved settings have loaded', async () => {
  mockStorage = { settings: DEFAULTS, settingsHydrated: false };
  const view = render(<SpeechRecognitionSettings />);
  await waitFor(() => expect(view.queryByRole('progressbar')).not.toBeInTheDocument());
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
