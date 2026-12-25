import { act, fireEvent, render, screen } from '@testing-library/react';

const setGlobalEnvVarsMock = jest.fn();
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({
    globalEnvVars: {},
    setGlobalEnvVars: (...args: unknown[]) => setGlobalEnvVarsMock(...args),
    deleteGlobalEnvVar: jest.fn(),
  }),
}));
jest.mock('@/frontend/components/shared/values/WaitingValues', () => () => null);
jest.mock('@/frontend/components/mcp/MCPEnvManager/EnvEditor', () => ({
  __esModule: true,
  default: ({ onSave }: { onSave: (env: Record<string, string>, changes?: unknown) => Promise<void> }) => (
    <>
      <button type="button" onClick={() => void onSave({ API_URL: 'https://example.test' }).catch(() => undefined)}>Save variables</button>
      <button type="button" onClick={() => void onSave({ NEW: 'x' }, { removed: [], renames: { NEW: 'OLD' } }).catch(() => undefined)}>Save rename</button>
    </>
  ),
}));

import GlobalEnvSettings from '@/frontend/components/Settings/GlobalEnvSettings';

const SAVED = 'Saved';
const FAILED = 'Not saved. Try again.';

beforeEach(() => {
  jest.useFakeTimers();
  setGlobalEnvVarsMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save variables' }));
  });
}

function advance(ms: number) {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

it('shows the saved message and hides it after 3 seconds', async () => {
  render(<GlobalEnvSettings />);
  await save();
  expect(setGlobalEnvVarsMock).toHaveBeenCalledWith({ API_URL: 'https://example.test' }, { removed: [], renames: {} });
  expect(screen.getByText(SAVED)).toBeInTheDocument();

  advance(2999);
  expect(screen.getByText(SAVED)).toBeInTheDocument();
  advance(1);
  expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
});

it('says which app starts with a value this person may not change', async () => {
  setGlobalEnvVarsMock.mockRejectedValue(Object.assign(new Error('x'), { code: 'HOST_ACCESS_REQUIRED', apps: ['files', 'mail'] }));
  render(<GlobalEnvSettings />);
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved: Apps that start with one of these values: files and mail. Only someone who may use the computer FLUJO runs on may change such a value.');
});

it('starts the 3 seconds again when the user saves again', async () => {
  render(<GlobalEnvSettings />);
  await save();
  advance(2000);
  await save();

  advance(2000);
  expect(screen.getByText(SAVED)).toBeInTheDocument();
  advance(1000);
  expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
});

it('keeps an error message until the next save, even when it follows a success', async () => {
  render(<GlobalEnvSettings />);
  await save();
  setGlobalEnvVarsMock.mockRejectedValue(new Error('disk full'));
  advance(2000);
  await save();
  expect(screen.getByText(FAILED)).toBeInTheDocument();

  advance(10_000);
  expect(screen.getByText(FAILED)).toBeInTheDocument();
  expect(jest.getTimerCount()).toBe(0);
});

it('says the old name of a renamed variable is kept, and leaves the note up (#1509)', async () => {
  render(<GlobalEnvSettings />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save rename' }));
  });
  expect(screen.getByText(/The old name OLD is still stored/)).toBeInTheDocument();
  advance(10_000);
  expect(screen.getByText(/The old name OLD is still stored/)).toBeInTheDocument();
});
