import { act, fireEvent, render, screen } from '@testing-library/react';
import AppsKeptReadySettings from '@/frontend/components/Settings/AppsKeptReadySettings';

jest.mock('@/frontend/services/reach');

const originalFetch = global.fetch;
let calls: Array<[string, string, unknown]>;
const serve = (apps: unknown[]) => {
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) calls.push([url, String(init.method), JSON.parse(String(init.body))]);
    return { ok: true, json: async () => apps };
  }) as never;
};
afterAll(() => { global.fetch = originalFetch; });

it('keeps an app ready at once and leaves out apps that are turned off', async () => {
  serve([{ name: 'my mail', alwaysOn: false }, { name: 'files', alwaysOn: true }, { name: 'old', disabled: true }]);
  render(<AppsKeptReadySettings />);
  expect(await screen.findByRole('switch', { name: 'files' })).toBeChecked();
  expect(screen.queryByRole('switch', { name: 'old' })).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'my mail' })); });
  expect(calls).toEqual([['/api/mcp/servers/my%20mail', 'PUT', { alwaysOn: true }]]);
  expect(screen.getByRole('switch', { name: 'my mail' })).toBeChecked();
});

it('keeps both when two apps are turned on one right after the other', async () => {
  serve([{ name: 'mail' }, { name: 'files' }]);
  render(<AppsKeptReadySettings />);
  await screen.findByRole('switch', { name: 'mail' });
  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: 'mail' }));
    fireEvent.click(screen.getByRole('switch', { name: 'files' }));
  });
  expect(screen.getByRole('switch', { name: 'mail' })).toBeChecked();
  expect(screen.getByRole('switch', { name: 'files' })).toBeChecked();
});

it('shows first the apps that stay ready, and the many others by name and folded', async () => {
  serve([...Array.from({ length: 30 }, (_, index) => ({ name: `app ${30 - index}`.replace(/ (\d)$/, ' 0$1') })), { name: 'zebra', alwaysOn: true }]);
  render(<AppsKeptReadySettings />);
  await screen.findByRole('switch', { name: 'zebra' });
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'The other apps (30)' })); });
  expect(screen.getAllByRole('switch').slice(0, 3).map(({ id }) => document.querySelector(`label[for="${id}"]`)?.textContent))
    .toEqual(['zebra', 'app 01', 'app 02']);
});

it('shows the apps the search is about, folded or not', async () => {
  serve(Array.from({ length: 30 }, (_, index) => ({ name: `app ${index}`, shownName: index === 7 ? 'Calendar' : undefined })));
  render(<AppsKeptReadySettings matches={(text) => text.includes('Cal')} />);
  expect(await screen.findByRole('switch', { name: 'Calendar' })).toBeInTheDocument();
  expect(screen.getAllByRole('switch')).toHaveLength(1);
});

it('asks once and says why when the person may not see them', async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: 'ADMIN_REQUIRED', code: 'ADMIN_REQUIRED' }) })) as never;
  render(<AppsKeptReadySettings />);
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByRole('alert')).toHaveTextContent('Only an admin may see and change this.');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

it('says so when no app is connected', async () => {
  serve([]);
  render(<AppsKeptReadySettings />);
  expect(await screen.findByText('No app is connected yet.')).toBeInTheDocument();
});
