/**
 * Settings → Folders apps may use (#1492): a three-way choice, the folder of the chat by default,
 * that carries over a choice saved by the old on/off switch.
 */
import { render, screen } from '@testing-library/react';
import { chooseOption } from '../../helpers/chooseOption';

const mockUpdateSettings = jest.fn();
let mockSettings: Record<string, unknown> = {};

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: mockSettings, settingsHydrated: true, updateSettings: async (change: (now: unknown) => unknown) => mockUpdateSettings(change(mockSettings)) }),
}));

import FolderAccessSettings from '@/frontend/components/Settings/FolderAccessSettings';

beforeEach(() => {
  mockUpdateSettings.mockReset();
  mockSettings = { speech: { enabled: true }, mcp: { lazyStart: true } };
});

const NAME = 'Folders apps may use';
const choose = (option: string) => chooseOption(NAME, option);

it('starts with the folder of the chat and says what that means', () => {
  render(<FolderAccessSettings />);
  expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('The folder of the chat');
  expect(screen.getByText(/In other chats they can use every folder/)).toBeInTheDocument();
});

it('saves the new choice without dropping other settings', async () => {
  render(<FolderAccessSettings />);
  await choose('Only project folders');
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({
    speech: { enabled: true },
    mcp: { lazyStart: true, folderAccess: 'always' },
  });
});

it('shows a choice saved by the old switch', () => {
  mockSettings = { speech: { enabled: true }, experimental: { restrictMcpFilesystemToRoots: true } };
  render(<FolderAccessSettings />);
  expect(screen.getByRole('combobox', { name: NAME })).toHaveTextContent('Only project folders');
  expect(screen.getByText(/In every chat, apps stay in your project folders/)).toBeInTheDocument();
});
