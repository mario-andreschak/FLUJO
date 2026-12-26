import { act, render, screen } from '@testing-library/react';
import AppearanceSettings from '@/frontend/components/Settings/AppearanceSettings';
import { ThemeProvider } from '@/frontend/contexts/ThemeContext';
import { saveItem, StorageKey } from '@/utils/storage';
import { chooseOption } from '../../helpers/chooseOption';

jest.mock('@/utils/storage', () => ({
  ...jest.requireActual('@/shared/types/storage'),
  loadItem: jest.fn(async (_key: string, otherwise: unknown) => otherwise),
  saveItem: jest.fn(),
}));

const saving = jest.mocked(saveItem);
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => { jest.useFakeTimers(); window.localStorage.clear(); });
afterEach(() => { jest.useRealTimers(); saving.mockReset(); });

it.each([
  ['Colours', 'Dark', StorageKey.THEME, 'dark'],
  ['Landscape', 'Off', StorageKey.LIVING_WORLD_ENABLED, 'off'],
])('says that %s is saved only once FLUJO has it, and tries again until then', async (label, choice, key, value) => {
  saving.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined);
  render(<ThemeProvider><AppearanceSettings /></ThemeProvider>);
  await pass(0);
  await chooseOption(label, choice);
  await pass(0);
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved yet. FLUJO keeps trying.');
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: label })).toHaveTextContent(choice);
  await pass(6_000);
  expect(saving).toHaveBeenCalledTimes(2);
  expect(saving).toHaveBeenLastCalledWith(key, value);
  expect(screen.getByText('Saved')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
