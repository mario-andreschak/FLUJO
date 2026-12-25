import { act, render, renderHook } from '@testing-library/react';
import { useMachineChanges } from '@/frontend/components/MachineChanges/machineChanges';
import { useAppUpdate } from '@/frontend/components/mcp/page/useAppUpdate';
import UsageSignal from '@/frontend/components/UsageSignal';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { collectBugReportContext } from '@/frontend/utils/bugReportContext';
import { version } from '../../../../package.json';
import type { AppConfig } from '@/frontend/components/mcp/page/appFacts';

jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ settingsHydrated: true }) }));

const app = { name: 'notes', transport: 'stdio', command: 'node', args: [], rootPath: 'mcp-servers/notes' } as unknown as AppConfig;
const originalFetch = global.fetch;
const asked = jest.fn(async (url: string) => ({ ok: true, status: 200, url, json: async () => ({}) }));
const [here] = knownWorkspaces.get();

beforeEach(() => { asked.mockClear(); global.fetch = asked as never; });
afterEach(() => act(() => knownWorkspaces.set([here])));
afterAll(() => { global.fetch = originalFetch; });

it.each([
  ['the signal of the day', '/api/telemetry/daily-active', () => render(<UsageSignal />)],
  ['what linked machines changed', '/api/fleet/changes', () => renderHook(() => useMachineChanges())],
  ['newer versions of a downloaded app', '/api/git', () => renderHook(() => useAppUpdate(app, false))],
])('a page asks for %s only for a person who gets an answer', async (_what, address, show) => {
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  const { unmount } = show();
  await act(async () => undefined);
  expect(asked).not.toHaveBeenCalled();
  unmount();
  knownWorkspaces.set([here]);
  show();
  await act(async () => undefined);
  expect(asked.mock.calls.map(([url]) => url)).toContain(address);
});

it('a report about a problem names the version for everybody, and how FLUJO was installed for an admin', async () => {
  knownWorkspaces.set([{ ...here, may: ['read', 'edit', 'run'] }]);
  expect(await collectBugReportContext()).toMatchObject({ appVersion: version, installMode: 'unknown' });
  expect(asked).not.toHaveBeenCalled();
  knownWorkspaces.set([here]);
  asked.mockResolvedValueOnce({ ok: true, status: 200, url: '', json: async () => ({ kind: 'npm' }) });
  expect(await collectBugReportContext()).toMatchObject({ appVersion: version, installMode: 'npm' });
});
