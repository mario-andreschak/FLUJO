/**
 * Settings → Speaking instead of typing never chooses anything by itself. It did once, while only the defaults were
 * known, and saved the defaults over every other choice, such as Folder access (#1492).
 */
import { render, screen } from '@testing-library/react';
import { chooseOption } from '../../helpers/chooseOption';

const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
const mockLoad = jest.fn();
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: SAVED, updateSettings: (change: (now: unknown) => unknown) => mockUpdateSettings(change(SAVED)) }),
}));
jest.mock('@/frontend/services/model', () => ({
  modelService: { tryLoadModels: () => mockLoad() },
}));

import SpeechRecognitionSettings from '@/frontend/components/Settings/SpeechRecognitionSettings';

const SAVED = { speech: { enabled: true }, mcp: { folderAccess: 'off' } };
const model = (id: string, name: string) => ({ id, name, provider: 'openai' });

beforeEach(() => mockUpdateSettings.mockClear());

it('shows the model that writes down speech, and saves nothing by itself', async () => {
  mockLoad.mockResolvedValue([model('chat', 'gpt-5'), model('speech', 'whisper-1')]);
  render(<SpeechRecognitionSettings />);
  expect(await screen.findByRole('combobox', { name: 'AI model that writes it down' })).toHaveTextContent('whisper-1');
  expect(screen.getByRole('switch', { name: 'Show the microphone at the message box' })).toBeChecked();
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});

it('offers a model whose name does not say that it writes down speech, and does not take it unasked', async () => {
  mockLoad.mockResolvedValue([model('own', 'my-own-speech')]);
  render(<SpeechRecognitionSettings />);
  expect(await screen.findByRole('link', { name: 'Add an AI model' })).toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  await chooseOption('AI model that writes it down', 'my-own-speech');
  expect(mockUpdateSettings).toHaveBeenCalledWith({ ...SAVED, speech: { enabled: true, transcriptionModelId: 'own' } });
});

it('leads to the AI models when none of them understands speech', async () => {
  mockLoad.mockResolvedValue([{ id: 'claude', name: 'Claude', provider: 'anthropic', adapter: 'anthropic' }]);
  render(<SpeechRecognitionSettings />);
  expect(await screen.findByRole('link', { name: 'Add an AI model' })).toHaveAttribute('href', '/models?add=1');
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});
