/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CreateBackupSettings from '@/frontend/components/Settings/CreateBackupSettings';
import RestoreBackupSettings from '@/frontend/components/Settings/RestoreBackupSettings';
const originalFetch = global.fetch;
beforeEach(() => {
  URL.createObjectURL = jest.fn(() => 'blob:backup');
  URL.revokeObjectURL = jest.fn();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
it.each(['partial', 'complete'])('downloads a %s archive with the correct visible outcome', async status => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, headers: new Headers({ 'X-Flujo-Backup-Status': status }), blob: async () => new Blob(['archive']) });
  render(<CreateBackupSettings open={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Make a backup' }));
  if (status === 'partial') {
    expect(await screen.findByText(/some things are missing/)).toBeInTheDocument();
    expect(screen.queryByText('The backup is in your downloads.')).not.toBeInTheDocument();
  } else expect(await screen.findByText('The backup is in your downloads.')).toBeInTheDocument();
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:backup');
});

it.each(['partial', 'failed', 'empty'])('retains the upload after a %s restore and allows retry', async status => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: status === 'partial', json: async () => ({ success: false, status, selectionResults: { models: { restored: 0, failed: 1 } } }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, status: 'complete' }) });
  const { container } = render(<RestoreBackupSettings open={false} />);
  const file = new File(['archive'], 'my-backup.zip', { type: 'application/zip' });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bring back a backup' })).toBeEnabled());
  expect(screen.getByText('my-backup.zip')).toBeInTheDocument();
  expect(screen.queryByText(/Everything is back/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
  expect(await screen.findByText(/Everything is back/)).toBeInTheDocument();
  expect(screen.queryByText('my-backup.zip')).not.toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

it('says why local apps stayed as they are when this person has no host access', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
    success: false, status: 'partial', code: 'HOST_ACCESS_REQUIRED', selectionResults: { mcpServers: { restored: 1, failed: 2 } },
  }) });
  render(<RestoreBackupSettings open={false} />);
  fireEvent.change(screen.getByLabelText('Choose the file'), { target: { files: [new File(['archive'], 'team.zip')] } });
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
  expect(await screen.findByText(/^Apps that run as programs .* were left as they are now\..*Not back: Apps\.$/)).toBeInTheDocument();
});

it.each(['network', 'non-JSON'])('retains the upload after a %s error and allows retry', async kind => {
  const fetchMock = jest.fn();
  if (kind === 'network') fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));
  else fetchMock.mockResolvedValueOnce({ ok: false, json: async () => { throw new SyntaxError('HTML response'); } });
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, status: 'complete' }) });
  global.fetch = fetchMock;
  render(<RestoreBackupSettings open={false} />);
  fireEvent.change(screen.getByLabelText('Choose the file'), { target: { files: [new File(['archive'], 'retry.zip')] } });
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
  expect(await screen.findByText(/That did not work\. Check the file/)).toBeInTheDocument();
  expect(screen.getByText('retry.zip')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bring back a backup' })).toBeEnabled());
  expect(screen.getByText(/That did not work\. Check the file/).closest('[role="alert"]')).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' }));
  expect(await screen.findByText(/Everything is back/)).toBeInTheDocument();
});

it('restores once when the confirm button is clicked twice (#1509)', async () => {
  let finish!: () => void;
  global.fetch = jest.fn(() => new Promise((resolve) => {
    finish = () => resolve({ ok: true, json: async () => ({ success: true, status: 'complete' }) });
  })) as unknown as typeof fetch;
  const { container } = render(<RestoreBackupSettings open={false} />);
  const file = new File(['archive'], 'my-backup.zip', { type: 'application/zip' });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Bring back a backup' }));
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Bring it back' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  finish();
  expect(await screen.findByText(/Everything is back/)).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});
