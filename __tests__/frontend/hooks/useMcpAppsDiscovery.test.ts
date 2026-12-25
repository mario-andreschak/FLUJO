import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { useMcpAppsDiscovery } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { mcpService } from '@/frontend/services/mcp';

jest.mock('@/frontend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: jest.fn(),
    listServerResources: jest.fn(),
    listServerTools: jest.fn(),
    clearCapabilitiesCache: jest.fn(),
    clearToolsCache: jest.fn(),
  },
}));

const service = jest.mocked(mcpService);
const APP_MIME = 'text/html;profile=mcp-app';
const has = (...configs: object[]) => configs as never;

beforeEach(() => {
  jest.clearAllMocks();
  service.listServerResources.mockResolvedValue({ resources: [], resourceTemplates: [] });
  service.listServerTools.mockResolvedValue({ tools: [] });
});

async function discover(options: Omit<Parameters<typeof useMcpAppsDiscovery>[0], 'active'> = {}) {
  const view = renderHook(() => useMcpAppsDiscovery({ active: true, ...options }));
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view.result;
}

it('looks only into apps that are on and may show views, and takes only real views', async () => {
  service.loadServerConfigs.mockResolvedValue(has(
    { name: 'enabled-apps', disabled: false, enableMcpApps: true },
    { name: 'disabled-apps', disabled: true, enableMcpApps: true },
    { name: 'not-opted-in', disabled: false, enableMcpApps: false },
  ));
  service.listServerResources.mockResolvedValue({
    resources: [
      { uri: 'ui://valid', name: 'Valid App', mimeType: APP_MIME },
      { uri: 'https://invalid', name: 'Bad URI', mimeType: APP_MIME },
      { uri: 'ui://bad-mime', name: 'Bad MIME', mimeType: 'text/html' },
    ],
    resourceTemplates: [],
  });
  const result = await discover();
  expect(result.current.apps.map(app => app.name)).toEqual(['Valid App']);
  expect(service.listServerResources.mock.calls).toEqual([['enabled-apps']]);
});

it('can keep every app that is on without asking the others for views', async () => {
  service.loadServerConfigs.mockResolvedValue(has(
    { name: 'enabled-apps', disabled: false, enableMcpApps: true },
    { name: 'tools-only', disabled: false, enableMcpApps: false },
    { name: 'disabled-tools', disabled: true, enableMcpApps: false },
  ));
  const result = await discover({ includeAllServers: true });
  expect(result.current.servers.map(server => server.name)).toEqual(['enabled-apps', 'tools-only']);
  expect(service.listServerResources.mock.calls).toEqual([['enabled-apps']]);
});

it('looks again when the person comes back to the window', async () => {
  const first = { name: 'first-app', disabled: false, enableMcpApps: true };
  service.loadServerConfigs.mockResolvedValueOnce(has(first)).mockResolvedValueOnce(has(first, { ...first, name: 'new-app' }));
  const result = await discover();
  expect(result.current.servers).toHaveLength(1);
  act(() => { fireEvent.focus(window); });
  await waitFor(() => expect(result.current.servers).toHaveLength(2));
});

it('keeps what one app did wrong away from the others', async () => {
  service.loadServerConfigs.mockResolvedValue(has(
    { name: 'offline', disabled: false, enableMcpApps: true },
    { name: 'empty', disabled: false, enableMcpApps: true },
  ));
  service.listServerResources.mockImplementation(async name => (
    { resources: [], resourceTemplates: [], ...(name === 'offline' && { error: 'Connection unavailable' }) }
  ));
  const result = await discover();
  expect(result.current.servers.map(({ name, error }) => [name, error])).toEqual([['offline', 'Connection unavailable'], ['empty', undefined]]);
});

it('finds a view that only a tool names', async () => {
  service.loadServerConfigs.mockResolvedValue(has({ name: 'terminal-server', disabled: false, enableMcpApps: true }));
  service.listServerResources.mockResolvedValue({ resources: [], resourceTemplates: [], error: 'resources/list is unavailable' });
  service.listServerTools.mockResolvedValue({
    tools: [{ name: 'open_terminal', inputSchema: { type: 'object' }, _meta: { ui: { resourceUri: 'ui://bash/real-terminal' } } }],
  } as never);
  const result = await discover();
  expect(result.current.apps).toEqual([expect.objectContaining({ name: 'Real Terminal', uri: 'ui://bash/real-terminal', toolNames: ['open_terminal'], listedResource: false })]);
});
