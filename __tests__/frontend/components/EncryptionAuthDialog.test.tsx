import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CredentialMigrationRecovery from '@/frontend/components/CredentialMigrationRecovery';
import EncryptionAuthDialog from '@/frontend/components/EncryptionAuthDialog';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { installChangeStream } from '../../helpers/changeStream';

const mockVerify = jest.fn();
const mockPush = jest.fn();
let mockPath = '/';
jest.mock('next/navigation', () => ({ usePathname: () => mockPath, useRouter: () => ({ push: mockPush }) }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ verifyKey: mockVerify }) }));
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({
  t: (key: string, values?: object) => values ? `${key} ${Object.values(values).join(' ')}` : key,
  formatList: (names: string[]) => names.join(' or '),
}) }));
jest.mock('@/frontend/utils/encryptionLock', () => ({
  installEncryptionLockInterceptor: jest.fn(), ENCRYPTION_LOCKED_EVENT: 'fixture-locked',
  ENCRYPTION_UNLOCKED_EVENT: 'fixture-unlocked',
}));
const savedFetch = global.fetch;
let mockFetch: jest.Mock;
function response(body: unknown, ok = true) { return { ok, json: async () => body } as Response; }
beforeEach(() => {
  mockVerify.mockReset().mockResolvedValue(true);
  mockFetch = jest.fn().mockResolvedValue(response({ initialized: false, locked: false, protection: 'uninitialized' }));
  global.fetch = mockFetch;
  sessionStorage.clear();
});
afterEach(() => { global.fetch = savedFetch; });
test('fresh local use has no password modal or initialization request', async () => {
  mockFetch.mockResolvedValue(response({ initialized: false, locked: false, protection: 'uninitialized' }));
  render(<EncryptionAuthDialog />);
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(mockVerify).not.toHaveBeenCalled();
  expect(mockFetch.mock.calls[0][0]).toBe('/api/encryption/secure?workspace=default-workspace');
});

async function locked() {
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'passphrase' }));
  render(<EncryptionAuthDialog />);
  return screen.findByLabelText(/^encryption.unlock.password/);
}

test('password visibility works and Escape cannot bypass an existing password', async () => {
  const password = await locked();
  expect(password).toHaveAttribute('type', 'password');
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.showPassword' }));
  expect(password).toHaveAttribute('type', 'text');
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.hidePassword' }));
  expect(password).toHaveAttribute('type', 'password');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('unlock rejects an empty password before sending a request', async () => {
  await locked();
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
  expect(await screen.findByText(/^encryption.unlock.required/)).toBeInTheDocument();
  expect(mockVerify).not.toHaveBeenCalled();
});

test('unlock broadcasts reload without storing or replacing the password', async () => {
  const password = await locked();
  const storage = jest.spyOn(Storage.prototype, 'setItem');
  const unlocked = jest.fn(); window.addEventListener('fixture-unlocked', unlocked);
  mockFetch.mockResolvedValue(response({ initialized: true, locked: false, protection: 'passphrase' }));
  fireEvent.change(password, { target: { value: 'long-owner-passphrase' } });
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
  await waitFor(() => expect(mockVerify).toHaveBeenCalledWith('long-owner-passphrase'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(storage).not.toHaveBeenCalled(); expect(unlocked).toHaveBeenCalledTimes(1);
  window.removeEventListener('fixture-unlocked', unlocked); storage.mockRestore();
});

test('goes within a second when somebody else unlocks, also with a half typed password', async () => {
  const stream = installChangeStream();
  const password = await locked();
  act(() => stream.open()[0].hello());
  const unlocked = jest.fn(); window.addEventListener('fixture-unlocked', unlocked);
  fireEvent.change(password, { target: { value: 'half of the pass' } });
  mockFetch.mockResolvedValue(response({ initialized: true, locked: false, protection: 'passphrase' }));
  act(() => stream.changed('keys'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 1_000 });
  expect(mockVerify).not.toHaveBeenCalled();
  expect(unlocked).toHaveBeenCalledTimes(1);
  window.removeEventListener('fixture-unlocked', unlocked);
});

test('failed unlock ignores raw diagnostics and clears the password', async () => {
  const password = await locked();
  mockVerify.mockRejectedValueOnce(new Error('private-server-secret'));
  fireEvent.change(password, { target: { value: 'long-owner-passphrase' } });
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
  expect(await screen.findByText(/^encryption.unlock.error/)).toBeInTheDocument();
  expect(password).toHaveValue('');
  expect(screen.queryByText('private-server-secret')).not.toBeInTheDocument();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('a browser authentication flag cannot hide a server lock after restart', async () => {
  sessionStorage.setItem('encryption_authenticated', 'true');
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'passphrase' }));
  render(<EncryptionAuthDialog />);
  expect(await screen.findByLabelText(/^encryption.unlock.password/)).toBeInTheDocument();
});
test('operator mount failure gives operator remediation and no field for a password that would not help', async () => {
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'operator-file' }));
  render(<EncryptionAuthDialog />);
  expect(await screen.findByText('encryption.operator.unavailable')).toBeInTheDocument();
  expect(screen.queryByLabelText(/^encryption.unlock.password/)).not.toBeInTheDocument();
  expect(mockVerify).not.toHaveBeenCalled();
});
test('a missing first-start operator mount does not offer a passphrase downgrade', async () => {
  mockFetch.mockResolvedValue(response({ initialized: false, locked: true, protection: 'operator-file' }));
  render(<EncryptionAuthDialog />);
  expect(await screen.findByText('encryption.operator.unavailable')).toBeInTheDocument();
  expect(screen.queryByLabelText('settings.encryption.newPassword')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'encryption.unlock.action' })).not.toBeInTheDocument();
});
test('unlocked operator and existing legacy profiles remain usable', async () => {
  mockFetch.mockResolvedValue(response({ initialized: true, locked: false, protection: 'operator-file' }));
  const { unmount } = render(<EncryptionAuthDialog />);
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); unmount();
  mockFetch.mockResolvedValue(response({ initialized: true, locked: false, protection: 'legacy-default' }));
  render(<EncryptionAuthDialog />);
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
test('asks for no password when FLUJO refused or did not answer, and asks again until it knows', async () => {
  jest.useFakeTimers();
  mockFetch.mockResolvedValue(response({ error: 'private-status-diagnostic' }, false));
  render(<EncryptionAuthDialog />);
  await act(() => jest.advanceTimersByTimeAsync(0));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'passphrase' }));
  await act(() => jest.advanceTimersByTimeAsync(10_000));
  expect(screen.getByLabelText(/^encryption.unlock.password/)).toBeInTheDocument();
  jest.useRealTimers();
});
test('a person who may only look reads that the keys are locked, without a password field', async () => {
  knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may: ['read'] }]);
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'passphrase', unlockedBy: ['Ravi', 'Sara'] }));
  render(<EncryptionAuthDialog />);
  expect(await screen.findByText('encryption.unlock.who Ravi or Sara')).toBeInTheDocument();
  expect(screen.queryByLabelText(/^encryption.unlock.password/)).not.toBeInTheDocument();
  act(() => knownWorkspaces.set([]));
});

describe('a member of a team whose keys are locked', () => {
  const places = [
    { name: 'default-workspace', title: 'office', color: '#6656E8', isDefault: true, roots: [], may: ['read', 'edit'] as const },
    { name: 'eva', color: '#123456', isDefault: false, roots: [], may: ['read', 'edit', 'admin'] as const },
  ];
  beforeEach(() => {
    knownWorkspaces.set(places);
    mockFetch.mockImplementation(async (address: string) => response(address === '/api/workspaces'
      ? { workspaces: places }
      : { initialized: true, locked: true, protection: 'passphrase', unlockedBy: ['Ravi', 'Sara'] }));
  });
  afterEach(() => { mockPath = '/'; act(() => knownWorkspaces.set([])); });

  test('reads whose keys they are, who can unlock them, and finds the way to another workspace', async () => {
    render(<EncryptionAuthDialog />);
    expect(await screen.findByRole('heading', { name: 'encryption.unlock.title office' })).toBeInTheDocument();
    expect(screen.getByText('encryption.unlock.who Ravi or Sara')).toBeInTheDocument();
    mockVerify.mockResolvedValue(false);
    fireEvent.change(screen.getByLabelText('encryption.unlock.password office'), { target: { value: 'a guess' } });
    fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
    expect(await screen.findByText('encryption.unlock.invalid office')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'workspace.selected office' }));
    expect(await screen.findByRole('button', { name: 'eva' })).toBeInTheDocument();
  });

  test('reads the chats meanwhile, and still sees that the keys are locked', async () => {
    mockPath = '/agents';
    const { rerender } = render(<EncryptionAuthDialog />);
    fireEvent.click(await screen.findByRole('button', { name: 'encryption.unlock.read' }));
    expect(mockPush).toHaveBeenCalledWith('/');
    mockPath = '/';
    rerender(<EncryptionAuthDialog />);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('note')).toHaveTextContent('encryption.unlock.title office. encryption.unlock.who Ravi or Sara');
    fireEvent(window, new CustomEvent('fixture-locked'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
test('without people who sign in there is no way past the lock', async () => {
  await locked();
  expect(screen.queryByRole('button', { name: 'encryption.unlock.read' })).not.toBeInTheDocument();
});

const pending = { initialized: true, locked: true, protection: 'migration-pending' };
async function recovery() {
  mockFetch.mockResolvedValue(response(pending));
  render(<EncryptionAuthDialog />);
  return screen.findByLabelText('encryption.recovery.passphrase');
}
function confirmRecovery(field: HTMLElement) {
  fireEvent.change(field, { target: { value: 'private-recovery-passphrase' } });
  fireEvent.click(screen.getByRole('checkbox'));
}
test('pending migration never offers ordinary setup or unlock and requires explicit confirmation', async () => {
  const field = await recovery();
  expect(screen.queryByLabelText(/^encryption.unlock.password/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('settings.encryption.newPassword')).not.toBeInTheDocument();
  fireEvent.change(field, { target: { value: 'private-recovery-passphrase' } });
  expect(screen.getByRole('button', { name: 'encryption.recovery.resume' })).toBeDisabled();
  expect(mockVerify).not.toHaveBeenCalled();
});
test.each(['resume', 'rollback'])('confirmed %s sends only explicit recovery and rereads locked status', async action => {
  const field = await recovery(); const unlocked = jest.fn();
  window.addEventListener('fixture-unlocked', unlocked);
  mockFetch.mockResolvedValueOnce(response({ status: action === 'resume' ? 'committed' : 'rolled-back' }))
    .mockResolvedValueOnce(response({ initialized: true, locked: true, protection: 'passphrase' }));
  confirmRecovery(field);
  fireEvent.click(screen.getByRole('button', { name: `encryption.recovery.${action}` }));
  expect(await screen.findByLabelText(/^encryption.unlock.password/)).toHaveValue('');
  expect(mockFetch.mock.calls[1][0]).toBe('/api/credential-migration?workspace=default-workspace');
  expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ action, recoveryPassphrase: 'private-recovery-passphrase', confirmMigration: true });
  expect(mockVerify).not.toHaveBeenCalled(); expect(unlocked).not.toHaveBeenCalled();
  window.removeEventListener('fixture-unlocked', unlocked);
});
test('failed recovery keeps pending controls, clears secrets and ignores server diagnostics', async () => {
  const field = await recovery();
  mockFetch.mockResolvedValueOnce(response({ error: 'private-server-secret' }, false));
  confirmRecovery(field); fireEvent.click(screen.getByRole('button', { name: 'encryption.recovery.resume' }));
  expect(await screen.findByText('encryption.recovery.failed')).toBeInTheDocument();
  await waitFor(() => expect(field).toHaveValue(''));
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.queryByText('private-server-secret')).not.toBeInTheDocument();
});
test('cancel aborts the request, clears the passphrase and rereads pending state without retrying', async () => {
  const field = await recovery();
  mockFetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  confirmRecovery(field); fireEvent.click(screen.getByRole('button', { name: 'encryption.recovery.resume' }));
  fireEvent.click(await screen.findByRole('button', { name: 'encryption.recovery.cancel' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
  expect(field).toHaveValue(''); expect(mockFetch.mock.calls[1][1].signal.aborted).toBe(true);
  expect(mockVerify).not.toHaveBeenCalled();
});
test('stale unlocked status cannot dismiss a newer pending status', async () => {
  let resolve!: (value: Response) => void;
  mockFetch.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }))
    .mockResolvedValueOnce(response(pending));
  render(<EncryptionAuthDialog />);
  fireEvent(window, new CustomEvent('fixture-locked'));
  expect(await screen.findByLabelText('encryption.recovery.passphrase')).toBeInTheDocument();
  resolve(response({ initialized: true, locked: false, protection: 'passphrase' }));
  await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
});
test('double Enter admits only one unlock mutation', async () => {
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'passphrase' }));
  mockVerify.mockImplementation(() => new Promise(() => {}));
  render(<EncryptionAuthDialog />);
  const field = await screen.findByLabelText(/^encryption.unlock.password/);
  fireEvent.change(field, { target: { value: 'private-owner-passphrase' } });
  fireEvent.submit(field.closest('form')!); fireEvent.submit(field.closest('form')!);
  expect(mockVerify).toHaveBeenCalledTimes(1);
});

test('recovery teardown aborts and discards the late result from the previous workspace', async () => {
  let resolve!: (value: Response) => void;
  const settled = jest.fn().mockResolvedValue(undefined);
  mockFetch.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  const { rerender } = render(<CredentialMigrationRecovery workspace="source" onSettled={settled} />);
  confirmRecovery(screen.getByLabelText('encryption.recovery.passphrase'));
  fireEvent.click(screen.getByRole('button', { name: 'encryption.recovery.resume' }));
  rerender(<CredentialMigrationRecovery workspace="destination" onSettled={settled} />);
  expect(mockFetch.mock.calls[0][0]).toBe('/api/credential-migration?workspace=source');
  expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.getByLabelText('encryption.recovery.passphrase')).toHaveValue('');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  resolve(response({ status: 'committed' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'encryption.recovery.resume' })).toBeDisabled());
  expect(settled).not.toHaveBeenCalled();
});

test('a workspace locked by the system key asks for the recovery key and says why (#1443)', async () => {
  mockFetch.mockResolvedValue(response({ initialized: true, locked: true, protection: 'os-store',
    systemKey: { available: 'windows', keptIn: 'windows', recoveryKeySaved: true, problem: 'English words of the server', problemKind: 'missing', retryAt: null } }));
  render(<EncryptionAuthDialog />);
  const field = await screen.findByLabelText('encryption.systemKey.label');
  expect(screen.getByText(/^encryption.systemKey.description/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('encryption.systemKey.problem.missing');
  expect(document.body).not.toHaveTextContent('English words of the server');
  fireEvent.change(field, { target: { value: 'the recovery key' } });
  fireEvent.click(screen.getByRole('button', { name: 'encryption.unlock.action' }));
  await waitFor(() => expect(mockVerify).toHaveBeenCalledWith('the recovery key'));
});
