import { act, fireEvent, render, screen } from '@testing-library/react';
import AppsKeptReadySettings from '@/frontend/components/Settings/AppsKeptReadySettings';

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

it('says so when no app is connected', async () => {
  serve([]);
  render(<AppsKeptReadySettings />);
  expect(await screen.findByText('No app is connected yet.')).toBeInTheDocument();
});
