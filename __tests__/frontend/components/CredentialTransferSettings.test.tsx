import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CredentialTransferSettings from '@/frontend/components/Settings/CredentialTransferSettings';

let selected = 'source-workspace';
let changed: () => void;
jest.mock('@/frontend/utils/workspaceSelection', () => ({
  ...jest.requireActual('@/frontend/utils/workspaceSelection'),
  getSelectedWorkspace: () => selected,
  onWorkspaceChanged: (listener: () => void) => { changed = listener; return jest.fn(); },
}));
const fetchMock = jest.fn();
const originalFetch = global.fetch;
const transfer = 'recipient-transfer-passphrase';
const local = 'private-local-passphrase';
const transferField = () => screen.getByLabelText('Password for the file');
const localField = () => screen.getByLabelText('Password for the new workspace');
function prepare() {
  fireEvent.change(transferField(), { target: { value: transfer } });
  fireEvent.click(screen.getByRole('checkbox'));
}
beforeEach(() => {
  jest.clearAllMocks(); selected = 'source-workspace'; global.fetch = fetchMock;
  URL.createObjectURL = jest.fn(() => 'blob:transfer'); URL.revokeObjectURL = jest.fn();
});
afterAll(() => { global.fetch = originalFetch; });

test('exports only after deliberate confirmation and clears passwords after failure without logging response details', async () => {
  fetchMock.mockResolvedValue({ ok: false });
  render(<CredentialTransferSettings />);
  const button = screen.getByRole('button', { name: 'Save the file' });
  fireEvent.change(transferField(), { target: { value: transfer } });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(button);
  await screen.findByText(/That did not work/);
  expect(transferField()).toHaveValue('');
  expect(fetchMock.mock.calls[0][0]).toBe('/api/credential-transfer?workspace=source-workspace');
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ recipientPassphrase: transfer, confirmCredentialTransfer: true });
  expect(fetchMock.mock.calls[0][0]).not.toContain(transfer);
});

test('restore sends fresh namespace and distinct local passphrase in multipart body and clears both after success', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ workspace: 'new-workspace' }) });
  render(<CredentialTransferSettings />); prepare();
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['ciphertext'], 'private.flujo-transfer')] } });
  fireEvent.change(screen.getByLabelText('Name of the new workspace'), { target: { value: 'new-workspace' } });
  fireEvent.change(localField(), { target: { value: transfer } });
  const button = screen.getByRole('button', { name: 'Open the file as a new workspace' });
  expect(button).toBeDisabled();
  fireEvent.change(localField(), { target: { value: local } }); fireEvent.click(button);
  await screen.findByText(/It is in new-workspace now/);
  const form = fetchMock.mock.calls[0][1].body as FormData;
  expect(form.get('recipientPassphrase')).toBe(transfer); expect(form.get('localPassphrase')).toBe(local);
  expect(form.get('workspace')).toBe('new-workspace'); expect(form.get('confirmCredentialTransfer')).toBe('true');
  expect(transferField()).toHaveValue(''); expect(localField()).toHaveValue('');
});

test('sends a large transfer in parts and names it in the request', async () => {
  let received = 0;
  fetchMock.mockImplementation(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => (
    init.method === 'PUT' ? { received: received += (init.body as Blob).size } : { workspace: 'new-workspace' }) }));
  render(<CredentialTransferSettings />); prepare();
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File([new Uint8Array(40 * 1024 ** 2)], 'private.flujo-transfer')] } });
  fireEvent.change(screen.getByLabelText('Name of the new workspace'), { target: { value: 'new-workspace' } });
  fireEvent.change(localField(), { target: { value: local } });
  fireEvent.click(screen.getByRole('button', { name: 'Open the file as a new workspace' }));
  await screen.findByText(/It is in new-workspace now/);
  const form = fetchMock.mock.lastCall![1].body as FormData;
  expect(received).toBe(40 * 1024 ** 2);
  expect(form.get('file')).toBeNull();
  expect(fetchMock.mock.calls[0][0]).toContain(`/api/uploads/${form.get('uploadId')}?`);
});

test('workspace changes cancel a request, clear credentials and discard a late ciphertext download', async () => {
  let finish!: (value: unknown) => void;
  fetchMock.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<CredentialTransferSettings />); prepare();
  fireEvent.click(screen.getByRole('button', { name: 'Save the file' }));
  act(() => { selected = 'other-workspace'; changed(); });
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  expect(transferField()).toHaveValue('');
  await act(async () => finish({ ok: true, blob: async () => new Blob(['ciphertext']) }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save the file' })).toBeDisabled());
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test.each([
  [400, 'too-old', /older than 24 hours/],
  [400, 'name-taken', /already a workspace with this name/],
  [403, undefined, /only on the computer FLUJO runs on/],
  [400, 'something new', /That did not work/],
])('says why a file does not open (%s %s)', async (status, code, words) => {
  fetchMock.mockResolvedValue({ ok: false, status, json: async () => ({ error: 'technical words', code }) });
  render(<CredentialTransferSettings />); prepare();
  fireEvent.click(screen.getByRole('button', { name: 'Save the file' }));
  expect(await screen.findByText(words)).toBeInTheDocument();
  expect(screen.queryByText(/technical words/)).not.toBeInTheDocument();
});
