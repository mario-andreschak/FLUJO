import { act, fireEvent, render, screen } from '@testing-library/react';
import AppViewSettings from '@/frontend/components/Settings/AppViewSettings';
import { chooseOption } from '../../helpers/chooseOption';

let mockMcp: Record<string, unknown>;
const mockUpdateSettings = jest.fn(async (_settings: unknown) => undefined);
jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => {
    const settings = { speech: { enabled: true }, mcp: mockMcp };
    return { settings, updateSettings: (change: (now: unknown) => unknown) => mockUpdateSettings(change(settings)) };
  },
}));

const originalFetch = global.fetch;
let entries: Array<Record<string, unknown>>;
let calls: Array<[string, string | undefined, unknown]>;

beforeEach(() => {
  mockMcp = { lazyStart: true };
  entries = [{ serverName: 'acme', uri: 'ui://acme/dashboard', decision: 'deny-always', updatedAt: 1 }];
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push([url, init?.method, init?.body && JSON.parse(String(init.body))]);
    if (init?.method === 'DELETE') entries = [];
    if (init?.method === 'POST') entries = [{ ...entries[0], decision: 'allow-always' }];
    return { ok: true, json: async () => ({ entries }) };
  }) as never;
});
afterAll(() => { global.fetch = originalFetch; });

it('lets views open by themselves unless the person wants to be asked, and keeps other settings', async () => {
  render(<AppViewSettings />);
  const ask = screen.getByRole('switch', { name: 'Ask before a view of an app opens' });
  expect(ask).not.toBeChecked();
  expect(calls).toEqual([]);
  await act(async () => { fireEvent.click(ask); });
  expect(mockUpdateSettings).toHaveBeenLastCalledWith({
    speech: { enabled: true }, mcp: { lazyStart: true, requireAppLaunchClick: true },
  });
});

it('shows what was decided for each app and changes or forgets it', async () => {
  mockMcp = { requireAppLaunchClick: true };
  render(<AppViewSettings />);
  expect(await screen.findByRole('combobox', { name: 'acme' })).toHaveTextContent('Stays closed');
  expect(calls[0][0]).toBe('/api/mcp/app-consent?manage=true');
  await chooseOption('acme', 'Opens by itself');
  expect(calls).toContainEqual(['/api/mcp/app-consent', 'POST', { serverName: 'acme', uri: 'ui://acme/dashboard', decision: 'allow-always' }]);
  expect(screen.getByRole('combobox', { name: 'acme' })).toHaveTextContent('Opens by itself');
  await chooseOption('acme', 'Ask again');
  expect(calls.some(([url, method]) => method === 'DELETE' && url.endsWith('?serverName=acme&uri=ui%3A%2F%2Facme%2Fdashboard'))).toBe(true);
  expect(await screen.findByText('Nothing yet.')).toBeInTheDocument();
});
