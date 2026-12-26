import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EncryptionSettings from '@/frontend/components/Settings/EncryptionSettings';

const mockSetKey = jest.fn();
const mockT = (key: string) => key;
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: mockT }) }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({
  setKey: mockSetKey, changeKey: jest.fn(), verifyKey: jest.fn(),
}) }));
const savedFetch = global.fetch;
afterEach(() => { global.fetch = savedFetch; });
test('operator profile is labeled separately and offers no browser passphrase replacement', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true,
    json: async () => ({ initialized: true, locked: false, protection: 'operator-file' }) });
  render(<EncryptionSettings open />);
  expect(await screen.findByText('settings.encryption.statusOperator')).toBeInTheDocument();
  expect(screen.getByText('settings.encryption.operatorHelp')).toBeInTheDocument();
  expect(screen.queryByLabelText('settings.encryption.newPassword')).not.toBeInTheDocument();
  expect(screen.queryByText('settings.encryption.statusDefault')).not.toBeInTheDocument();
});
test('keys with the password of every FLUJO get a new one with two fields and one button, and the rest is behind More', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true,
    json: async () => ({ initialized: true, locked: false, protection: 'legacy-default' }) });
  mockSetKey.mockResolvedValue(undefined);
  render(<EncryptionSettings open />);
  expect(await screen.findByText('settings.encryption.statusDefault')).toBeInTheDocument();
  expect(screen.getByText('settings.encryption.migrationRequired')).toBeInTheDocument();
  expect(screen.getByText('encryption.recovery.minLength')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'settings.migration.preflight' })).not.toBeInTheDocument();
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const set = () => fireEvent.click(screen.getByRole('button', { name: 'settings.encryption.setAction' }));
  type('settings.encryption.newPassword', 'only-12-long');
  type('settings.encryption.confirmPassword', 'only-12-long');
  set();
  await waitFor(() => expect(screen.getAllByText('encryption.recovery.minLength')).toHaveLength(2));
  expect(mockSetKey).not.toHaveBeenCalled();
  type('settings.encryption.newPassword', 'sixteen-letters-long');
  type('settings.encryption.confirmPassword', 'sixteen-letters-long');
  set();
  await waitFor(() => expect(mockSetKey).toHaveBeenCalledWith('sixteen-letters-long'));
  fireEvent.click(screen.getByRole('button', { name: 'settings.encryption.more' }));
  expect(screen.getByRole('button', { name: 'settings.migration.preflight' })).toBeInTheDocument();
});

test('optional custom password setup remains available in Settings for a fresh unlocked workspace', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true,
    json: async () => ({ initialized: false, locked: false, protection: 'uninitialized' }) });
  render(<EncryptionSettings open />);
  expect(await screen.findByLabelText('settings.encryption.newPassword')).toBeInTheDocument();
  expect(screen.queryByText('settings.encryption.migrationRequired')).not.toBeInTheDocument();
  expect(screen.queryByText('settings.migration.title')).not.toBeInTheDocument();
});

test('says which saved keys are lost, also before a new one is saved', async () => {
  const answer = { initialized: false, locked: false, protection: 'uninitialized', lostKeys: true };
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => answer });
  const { unmount } = render(<EncryptionSettings open />);
  expect(await screen.findByText('settings.encryption.lostKeys')).toBeInTheDocument();
  expect(screen.queryByText('settings.encryption.statusNone')).not.toBeInTheDocument();
  unmount();

  Object.assign(answer, { initialized: true, protection: 'legacy-default', lostKeys: undefined });
  render(<EncryptionSettings open />);
  expect(await screen.findByText('settings.encryption.statusDefault')).toBeInTheDocument();
  expect(screen.queryByText('settings.encryption.lostKeys')).not.toBeInTheDocument();
});

test('private password changes remain available alongside optional retirement migration', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true,
    json: async () => ({ initialized: true, locked: true, protection: 'passphrase' }) });
  render(<EncryptionSettings open />);
  expect(await screen.findByText('settings.encryption.statusCustom')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'settings.encryption.changeAction' })).toBeInTheDocument();
  expect(screen.getByText('settings.migration.title')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'settings.migration.preflight' })).not.toBeInTheDocument();
  expect(screen.queryByText('settings.encryption.migrationRequired')).not.toBeInTheDocument();
});

describe('system key protection (#1443)', () => {
  const systemKey = { available: 'windows', keptIn: 'windows', recoveryKeySaved: false, problem: null, retryAt: null };
  function serve(status: Record<string, unknown>) {
    const calls: Array<{ url: string; body: unknown }> = [];
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), body });
      if (String(url).includes('/api/encryption/system-key')) {
        return { ok: true, json: async () => body.action === 'reveal' ? { recoveryKey: 'RECOVERY-key_0123456789abcdefghijklmnopqrstuvwx' } : { saved: true } };
      }
      return { ok: true, json: async () => status };
    });
    return calls;
  }

  test('shows the protection, the recovery key and remembers that it was saved; no public-password warning', async () => {
    const calls = serve({ initialized: true, locked: false, protection: 'os-store', systemKey });
    render(<EncryptionSettings open />);
    expect(await screen.findByRole('button', { name: 'settings.systemKey.show' })).toBeInTheDocument();
    expect(screen.getByText('settings.systemKey.status')).toBeInTheDocument();
    expect(screen.getByText('settings.systemKey.help')).toBeInTheDocument();
    expect(screen.getByText('settings.systemKey.recoveryNotSaved')).toBeInTheDocument();
    expect(screen.queryByText('settings.encryption.migrationRequired')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.encryption.default1', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('settings.encryption.newPassword')).not.toBeInTheDocument();
    expect(screen.getByText('settings.migration.title')).toBeInTheDocument();

    screen.getByRole('button', { name: 'settings.systemKey.show' }).click();
    expect(await screen.findByDisplayValue('RECOVERY-key_0123456789abcdefghijklmnopqrstuvwx')).toBeInTheDocument();
    expect(calls.find(call => call.url.includes('/api/encryption/system-key'))?.body).toEqual({ action: 'reveal' });

    screen.getByRole('button', { name: 'settings.systemKey.markSaved' }).click();
    expect(await screen.findByText('settings.systemKey.recoverySaved')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('RECOVERY-key_0123456789abcdefghijklmnopqrstuvwx')).not.toBeInTheDocument();
  });

  test('explains plainly when the store does not answer, without offering the recovery key panel', async () => {
    serve({ initialized: true, locked: true, protection: 'os-store',
      systemKey: { ...systemKey, problem: 'Windows did not hand over FLUJO\'s key just now.' } });
    render(<EncryptionSettings open />);
    expect(await screen.findByText(/settings.systemKey.locked/)).toHaveTextContent('Windows did not hand over FLUJO\'s key just now.');
    expect(screen.queryByRole('button', { name: 'settings.systemKey.show' })).not.toBeInTheDocument();
  });

  test('says the move is automatic while a default workspace waits for it, and warns where no store exists', async () => {
    serve({ initialized: true, locked: false, protection: 'legacy-default', systemKey: { ...systemKey, keptIn: null } });
    const { unmount } = render(<EncryptionSettings open />);
    expect(await screen.findByText('settings.systemKey.movePending')).toBeInTheDocument();
    unmount();
    serve({ initialized: true, locked: false, protection: 'legacy-default' });
    render(<EncryptionSettings open />);
    expect(await screen.findByText('settings.encryption.migrationRequired')).toBeInTheDocument();
  });
});
