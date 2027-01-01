import { act, fireEvent, render, screen } from '@testing-library/react';

const setGlobalEnvVarsMock = jest.fn();
const plain = (value: string) => ({ value, metadata: { isSecret: false } });
const mockValues = { CITY: { value: 'Bern', metadata: { isSecret: false } } };
jest.mock('@/frontend/contexts/StorageContext', () => ({
  ...jest.requireActual('@/frontend/contexts/StorageContext'),
  useStorage: () => ({
    globalEnvVars: mockValues,
    setGlobalEnvVars: (...args: unknown[]) => setGlobalEnvVarsMock(...args),
  }),
}));
jest.mock('@/frontend/components/shared/values/WaitingValues', () => () => null);
jest.mock('@/frontend/components/mcp/MCPEnvManager/EnvEditor', () => ({
  __esModule: true,
  default: ({ onSave }: { onSave: (env: Record<string, unknown>, changes: unknown) => Promise<void> }) => (
    <>
      <button type="button" onClick={() => void onSave({ CITY: plain('Bern'), API_URL: plain('https://example.test') }, { removed: ['GONE'], renames: {} }).catch(() => undefined)}>Save variables</button>
      <button type="button" onClick={() => void onSave({ NEW: plain('x') }, { removed: [], renames: { NEW: 'OLD' } }).catch(() => undefined)}>Save rename</button>
    </>
  ),
}));

import GlobalEnvSettings from '@/frontend/components/Settings/GlobalEnvSettings';
import { RequestError } from '@/frontend/utils/request';
import { ValuesChanged } from '@/frontend/services/sharedValues';

const SAVED = 'Saved';
const FAILED = 'Not saved.';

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
  expect(setGlobalEnvVarsMock).toHaveBeenCalledWith({ API_URL: plain('https://example.test') }, { removed: ['GONE'], renames: {}, seen: mockValues });
  expect(screen.getByText(SAVED)).toBeInTheDocument();

  advance(2999);
  expect(screen.getByText(SAVED)).toBeInTheDocument();
  advance(1);
  expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
});

it('says which app starts with a value this person may not change', async () => {
  setGlobalEnvVarsMock.mockRejectedValue(new RequestError({ error: 'x', code: 'start-value', values: { names: ['files', 'mail'] } }, 403));
  render(<GlobalEnvSettings />);
  await save();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. Apps that start with one of these values: files and mail. Only someone who may use the computer FLUJO runs on may change such a value.');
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

describe('when others changed the same values meanwhile', () => {
  const current = { API_URL: { ...plain('https://theirs.test'), revision: 'r2' }, GONE: null };
  const choose = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

  beforeEach(async () => {
    setGlobalEnvVarsMock.mockRejectedValueOnce(new ValuesChanged(current));
    render(<GlobalEnvSettings />);
    await save();
    expect(screen.getByRole('dialog', { name: 'Changed in the meantime' })).toHaveTextContent('API_URL is now “https://theirs.test”.');
    expect(screen.getByText('GONE was removed.')).toBeInTheDocument();
    expect(screen.queryByText(SAVED)).not.toBeInTheDocument();
  });

  it('saves the own ones over what the person has seen now', async () => {
    await choose('Save mine');
    expect(setGlobalEnvVarsMock).toHaveBeenLastCalledWith({ API_URL: plain('https://example.test') }, { removed: ['GONE'], renames: {}, seen: { ...mockValues, ...current } });
    expect(screen.getByText(SAVED)).toBeInTheDocument();
  });

  it('asks again when they changed once more', async () => {
    setGlobalEnvVarsMock.mockRejectedValueOnce(new ValuesChanged({ API_URL: null }));
    await choose('Save mine');
    expect(screen.getByRole('dialog')).toHaveTextContent('API_URL was removed.');
  });

  it('leaves those as they are and saves the rest', async () => {
    await choose('Leave it as it is now');
    expect(setGlobalEnvVarsMock).toHaveBeenLastCalledWith({}, { removed: [], renames: {}, seen: mockValues });
  });

  it('goes back to what was typed when the question is closed', async () => {
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(setGlobalEnvVarsMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });
});
