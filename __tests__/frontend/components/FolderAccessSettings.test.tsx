/**
 * Settings → Folder access (#1492): a three-way choice, "Auto" by default,
 * that carries over a choice saved by the old on/off switch.
 */
import { fireEvent, render, screen } from '@testing-library/react';

const mockUpdateSettings = jest.fn();
let mockSettings: Record<string, unknown> = {};

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: mockSettings, settingsHydrated: true, updateSettings: mockUpdateSettings }),
}));

import FolderAccessSettings from '@/frontend/components/Settings/FolderAccessSettings';

beforeEach(() => {
  mockUpdateSettings.mockReset();
  mockSettings = { speech: { enabled: true }, mcp: { lazyStart: true } };
});

const choice = (name: string) => screen.getByRole('button', { name });

it('offers Off, Auto and Always with Auto chosen by default', () => {
  render(<FolderAccessSettings />);
  expect(screen.getByRole('group', { name: 'Limit tool servers to your project folders' })).toBeInTheDocument();
  expect(choice('Off')).toHaveAttribute('aria-pressed', 'false');
  expect(choice('Auto')).toHaveAttribute('aria-pressed', 'true');
  expect(choice('Always')).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByText(/In a chat without a project, they can use every folder/)).toBeInTheDocument();
});

it('saves the new choice without dropping other settings', () => {
  render(<FolderAccessSettings />);
  fireEvent.click(choice('Always'));
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({
    speech: { enabled: true },
    mcp: { lazyStart: true, folderAccess: 'always' },
  });
});

it('does not save when the chosen option is clicked again', () => {
  render(<FolderAccessSettings />);
  fireEvent.click(choice('Auto'));
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});

it('shows a choice saved by the old switch', () => {
  mockSettings = { speech: { enabled: true }, experimental: { restrictMcpFilesystemToRoots: true } };
  render(<FolderAccessSettings />);
  expect(choice('Always')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/In every chat, tool servers can use only your project folders/)).toBeInTheDocument();
});
