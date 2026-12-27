/** One look at all apps costs one read of their settings, and nothing is told while nothing changes. */
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => [
    { name: 'srv', transport: 'streamable', serverUrl: 'https://srv.example.test/mcp', disabled: false },
    ...Array.from({ length: 50 }, (_, index) => ({ name: `off-${index}`, transport: 'stdio', command: 'x', args: [], env: {}, disabled: true })),
  ]),
}));
const listToolsMock = jest.fn();
jest.mock('@/backend/services/mcp/tools', () => ({ listServerTools: (...args: unknown[]) => listToolsMock(...args) }));

import { MCPService } from '@/backend/services/mcp';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';

const makeClient = () => ({ connect: jest.fn(async () => undefined), close: jest.fn(async () => undefined), transport: {} });

beforeEach(() => {
  listToolsMock.mockReset();
  global.__mcp_clients?.clear();
  global.__mcp_tool_counts?.clear();
});

it('reads the settings of the apps once for all of them, and counts the tools of a slow one once', async () => {
  const svc = new MCPService();
  global.__mcp_clients?.set('srv', makeClient() as never);
  let answer!: (value: unknown) => void;
  listToolsMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  jest.mocked(loadServerConfigs).mockClear();
  const first = await svc.getAllServerStatuses();
  expect(Object.keys(first)).toHaveLength(51);
  while (listToolsMock.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve));
  const readsOfOne = jest.mocked(loadServerConfigs).mock.calls.length;
  for (let look = 0; look < 3; look += 1) expect((await svc.getAllServerStatuses()).srv.countingTools).toBe(true);
  expect(listToolsMock).toHaveBeenCalledTimes(1);
  expect(jest.mocked(loadServerConfigs).mock.calls.length).toBeLessThanOrEqual(readsOfOne + 3);
  answer({ tools: [] });
  await new Promise((resolve) => setImmediate(resolve));
});

it('tells the pages when an app starts, stops or was counted, and nothing while all of them stay the same', async () => {
  const heard: string[] = [];
  const stop = followWorkspaceChanges((topic) => heard.push(topic));
  try {
    const svc = new MCPService();
    listToolsMock.mockResolvedValue({ tools: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] });
    global.__mcp_clients?.set('srv', makeClient() as never);
    expect(heard).toEqual(['connections']);
    await svc.listServerTools('srv');
    expect(heard).toEqual(['connections', 'connections']);
    await svc.listServerTools('srv');
    await svc.getAllServerStatuses();
    await svc.getAllServerStatuses();
    expect(heard).toHaveLength(2);
    global.__mcp_clients?.delete('srv');
    expect(heard).toHaveLength(3);
  } finally {
    stop();
  }
});
