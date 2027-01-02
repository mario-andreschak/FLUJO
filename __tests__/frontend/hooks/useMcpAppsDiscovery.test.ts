/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, cleanup, renderHook } from '@testing-library/react';
import { useMcpAppsDiscovery } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { mcpService } from '@/frontend/services/mcp';
import type { ChangeTopic } from '@/shared/types/changes';
import { installChangeStream } from '../../helpers/changeStream';

jest.mock('@/frontend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: jest.fn(),
    loadStatuses: jest.fn(),
    listServerResources: jest.fn(),
    listServerTools: jest.fn(),
    clearCapabilitiesCache: jest.fn(),
    clearToolsCache: jest.fn(),
  },
}));

const service = jest.mocked(mcpService);
const NO_FILES = { resources: [], resourceTemplates: [] };
const app = (name: string, more: object = {}) => ({ name, disabled: false, enableMcpApps: true, ...more });
const has = (...apps: object[]) => service.loadServerConfigs.mockResolvedValue(apps as never);
const states = (of: Record<string, string>) =>
  service.loadStatuses.mockResolvedValue(Object.fromEntries(Object.entries(of).map(([name, status]) => [name, { status }])));
const showsView = (name: string) => ({
  tools: [{ name: `open_${name}`, inputSchema: { type: 'object' as const }, _meta: { ui: { resourceUri: `ui://${name}/view` } } }],
});
const askedFor = () => service.listServerTools.mock.calls.map(([name]) => name);

let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  stream = installChangeStream();
  service.listServerResources.mockResolvedValue(NO_FILES);
  service.listServerTools.mockImplementation(async name => showsView(name));
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const aMoment = () => act(() => jest.advanceTimersByTimeAsync(3_000));
const changed = (...topics: ChangeTopic[]) => {
  stream.changed(...topics);
  return aMoment();
};

async function look() {
  const { result } = renderHook(() => useMcpAppsDiscovery());
  await aMoment();
  return {
    views: () => result.current.servers.flatMap(({ views }) => views.map(({ uri }) => uri)),
    silent: () => result.current.servers.flatMap(({ config, error }) => error === undefined ? [] : [[config.name, error]]),
    now: () => result.current,
  };
}

it('looks only into apps that are on and may show views, and takes only real views', async () => {
  has(app('open'), app('off', { disabled: true }), app('without-views', { enableMcpApps: false }));
  const mimeType = 'text/html;profile=mcp-app';
  service.listServerResources.mockResolvedValue({
    ...NO_FILES,
    resources: [
      { uri: 'ui://valid', name: 'Valid App', mimeType },
      { uri: 'https://invalid', name: 'Bad URI', mimeType },
      { uri: 'ui://bad-mime', name: 'Bad MIME', mimeType: 'text/html' },
    ],
  });
  service.listServerTools.mockResolvedValue({ tools: [] });
  const { views } = await look();
  expect(views()).toEqual(['ui://valid']);
  expect(askedFor()).toEqual(['open']);
});

it('finds a view that only a tool names', async () => {
  has(app('terminal'));
  service.listServerResources.mockResolvedValue({ ...NO_FILES, error: 'resources/list is unavailable' });
  service.listServerTools.mockResolvedValue({ tools: [{ ...showsView('').tools[0], _meta: { ui: { resourceUri: 'ui://bash/real-terminal' } } }] });
  const { now, silent } = await look();
  expect(now().servers[0].views).toEqual([expect.objectContaining({ name: 'Real Terminal', uri: 'ui://bash/real-terminal', tools: [expect.anything()] })]);
  expect(silent()).toEqual([]);
});

it('shows the views of an app that is added, leaves out one that is turned off, and asks only those that changed', async () => {
  has();
  const { views, now } = await look();
  expect(now()).toMatchObject({ servers: [], loading: false });
  has(app('files'));
  await changed('servers');
  expect(views()).toEqual(['ui://files/view']);
  has(app('files'), app('mail'));
  await changed('servers');
  expect(views()).toEqual(['ui://files/view', 'ui://mail/view']);
  expect(askedFor()).toEqual(['files', 'mail']);
  expect(service.clearToolsCache).not.toHaveBeenCalled();
  has(app('files', { disabled: true }), app('mail', { env: { BOX: 'work' } }));
  await changed('servers');
  expect(views()).toEqual(['ui://mail/view']);
  expect(askedFor()).toEqual(['files', 'mail', 'mail']);
  expect(service.clearToolsCache.mock.calls).toEqual([['mail']]);
});

it('keeps what one app did wrong away from the others, and says it too when only its tools are missing', async () => {
  has(app('away'), app('files'), app('without-tools'));
  states({});
  service.listServerResources.mockImplementation(async name => name === 'away' ? { ...NO_FILES, error: 'Connection unavailable' } : NO_FILES);
  service.listServerTools.mockImplementation(async name => name === 'files' ? showsView(name) : { tools: [], error: 'No tools' });
  const { views, silent } = await look();
  expect(views()).toEqual(['ui://files/view']);
  expect(silent()).toEqual([['away', 'Connection unavailable'], ['without-tools', 'No tools']]);
});

it('asks an app that did not answer again when it is connected', async () => {
  has(app('files'), app('slow'));
  states({ files: 'connected', slow: 'connecting' });
  service.listServerTools.mockImplementation(async name => name === 'files' ? showsView(name) : { tools: [], error: 'Not ready' });
  const { views, silent } = await look();
  expect(silent()).toEqual([['slow', 'Not ready']]);
  await changed('connections');
  expect(askedFor()).toEqual(['files', 'slow']);
  service.listServerTools.mockImplementation(async name => showsView(name));
  states({ files: 'connected', slow: 'connected' });
  await changed('connections');
  expect(views()).toEqual(['ui://files/view', 'ui://slow/view']);
  expect(silent()).toEqual([]);
  service.loadStatuses.mockClear();
  await changed('connections');
  expect(service.loadStatuses).not.toHaveBeenCalled();
});

it('never goes on asking an app that is connected and still does not answer', async () => {
  has(app('odd'));
  states({ odd: 'connected' });
  service.listServerTools.mockImplementation(async () => {
    stream.changed('connections');
    return { tools: [], error: 'Out of order' };
  });
  const { silent } = await look();
  for (let round = 0; round < 5; round += 1) await changed('connections');
  expect(askedFor()).toEqual(['odd', 'odd']);
  states({ odd: 'disconnected' });
  await changed('connections');
  states({ odd: 'connected' });
  for (let round = 0; round < 5; round += 1) await changed('connections');
  expect(askedFor()).toEqual(['odd', 'odd', 'odd']);
  expect(silent()).toEqual([['odd', 'Out of order']]);
});

it('tries again by itself when it cannot be read which apps there are', async () => {
  service.loadServerConfigs.mockResolvedValue({ error: 'No answer', failure: undefined });
  const { now, views } = await look();
  expect(now()).toMatchObject({ error: 'No answer', loading: false });
  has(app('files'));
  await act(() => jest.advanceTimersByTimeAsync(20_000));
  expect(views()).toEqual(['ui://files/view']);
  expect(now().error).toBeUndefined();
});

it('asks all of them anew when somebody wants it', async () => {
  has(app('files'), app('mail'));
  const { now, views } = await look();
  service.listServerTools.mockResolvedValue({ tools: [] });
  act(() => { void now().refresh(); });
  expect(now().refreshing).toBe(true);
  await aMoment();
  expect(now().refreshing).toBe(false);
  expect(views()).toEqual([]);
  expect(askedFor()).toEqual(['files', 'mail', 'files', 'mail']);
});
