import { act, fireEvent, render, screen } from '@testing-library/react';
import StorageNotice from '@/frontend/components/StorageNotice';
import type { StorageStatus } from '@/shared/types/waitingSave';
import { installChangeStream } from '../../helpers/changeStream';

const status = jest.fn<StorageStatus, []>();
const quiet: StorageStatus = { traceNotWritten: false, workWaitsForMemory: false, didPeopleSignInBefore: false, waiting: [] };
const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  jest.useFakeTimers();
  stream = installChangeStream();
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => status() })) as unknown as typeof fetch;
});
afterEach(() => { jest.useRealTimers(); });

it('says on every page what is not saved yet and why, until it is saved', async () => {
  status.mockReturnValue({ ...quiet, traceNotWritten: true, workWaitsForMemory: true, waiting: [
    { kind: 'goal', id: 'a', problem: 'full' }, { kind: 'goal', id: 'b', problem: 'full' }, { kind: 'team', id: 'c', problem: 'full' },
  ] });
  render(<StorageNotice />);
  await passTime(0);
  expect(screen.getAllByRole('alert')).toHaveLength(3);
  expect(screen.getByText(/^New work waits: FLUJO has too little free memory/)).toBeInTheDocument();
  expect(screen.getByText(/Waiting: the goal of a chat, an AI team\./)).toBeInTheDocument();

  status.mockReturnValue(quiet);
  await act(async () => { stream.open()[0].hello(); stream.open()[0].changed('saving'); });
  await passTime(5_000);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('asks once whether people should sign in again where they did before, and leaves it off when told so', async () => {
  status.mockReturnValue({ ...quiet, didPeopleSignInBefore: true });
  render(<StorageNotice />);
  await passTime(0);
  expect(screen.getByRole('alert')).toHaveTextContent('Should people sign in again?');
  expect(screen.getByRole('link', { name: 'Turn on sign-in' })).toHaveAttribute('href', '/settings?section=users');

  status.mockReturnValue(quiet);
  fireEvent.click(screen.getByRole('button', { name: 'Leave sign-in off' }));
  await passTime(0);
  expect(fetch).toHaveBeenCalledWith('/api/accounts/mode', expect.objectContaining({ method: 'POST', body: JSON.stringify({ enabled: false }) }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('covers an open page while the list of people is not there, and goes on where it was', async () => {
  let isGone = true;
  globalThis.fetch = jest.fn(async (address: string) => isGone
    ? { ok: false, status: 503, json: async () => ({ code: 'ACCOUNTS_DAMAGED', problem: 'missing', installMode: 'container' }) }
    : { ok: true, status: 200, json: async () => (address === '/api/accounts/session' ? { mode: 'on', user: { name: 'mia' } } : quiet) }) as unknown as typeof fetch;
  render(<><textarea aria-label="Message" defaultValue="half a sentence" /><StorageNotice /></>);
  await passTime(0);
  expect(screen.getByRole('heading', { name: 'The list of people of this FLUJO is missing' })).toBeInTheDocument();
  expect(screen.getByText('docker compose exec flujo node scripts/accounts-cli.mjs list')).toBeInTheDocument();
  expect(screen.getByText('docker compose exec flujo node scripts/accounts-cli.mjs init anna')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

  isGone = false;
  await passTime(5_000);
  await passTime(1_000);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('half a sentence');
});

it('keeps the page covered when the list is back and this browser has to sign in again', async () => {
  let isGone = true;
  globalThis.fetch = jest.fn(async (address: string) => {
    if (isGone) return { ok: false, status: 503, json: async () => ({ code: 'ACCOUNTS_DAMAGED', problem: 'missing', installMode: 'npm' }) };
    if (address === '/api/accounts/session') return new Promise(() => undefined);
    return { ok: false, status: 401, json: async () => ({ code: 'ACCOUNT_SIGN_IN_REQUIRED' }) };
  }) as unknown as typeof fetch;
  render(<StorageNotice />);
  await passTime(0);
  expect(screen.getByRole('dialog')).toBeInTheDocument();

  isGone = false;
  await act(async () => { stream.open()[0].hello(); stream.open()[0].changed('saving'); });
  await passTime(5_000);
  expect(fetch).toHaveBeenLastCalledWith('/api/accounts/session', expect.anything());
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
