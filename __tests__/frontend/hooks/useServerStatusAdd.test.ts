import { act, renderHook, waitFor } from '@testing-library/react';
import { useServerStatus } from '@/frontend/hooks/useServerStatus';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import { installChangeStream } from '../../helpers/changeStream';

jest.mock('@/frontend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: jest.fn(),
    loadStatuses: jest.fn(),
    getServerStatus: jest.fn(),
    createServerConfig: jest.fn(),
    updateServerConfig: jest.fn(),
  },
}));

const service = jest.mocked(mcpService);
const existing = {
  name: 'search', transport: 'stdio', command: 'node', args: ['search.js'], env: { KEY: 'kept' }, disabled: false,
} as unknown as MCPServerConfig;
const sameName = {
  name: 'search', transport: 'stdio', command: 'python', args: ['other.py'], env: {}, disabled: false,
} as unknown as MCPServerConfig;

async function renderLoaded() {
  const view = renderHook(() => useServerStatus());
  await waitFor(() => expect(view.result.current.servers).toHaveLength(1));
  return view;
}

it('shows the apps before any of them has answered, and asks once for all of them', async () => {
  const apps = Array.from({ length: 200 }, (_, index) => ({ ...existing, name: `app-${index}` }) as MCPServerConfig);
  service.loadServerConfigs.mockResolvedValue(apps);
  let answer!: (statuses: Awaited<ReturnType<typeof mcpService.loadStatuses>>) => void;
  service.loadStatuses.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { result } = renderHook(() => useServerStatus());
  await waitFor(() => expect(result.current.servers).toHaveLength(200));
  expect(result.current.isLoading).toBe(false);
  expect(result.current.servers[7].status).toBe('connecting');
  await act(async () => { answer({ 'app-7': { status: 'error', message: 'It stopped.' } }); });
  expect(result.current.servers[7]).toMatchObject({ status: 'error', error: 'It stopped.' });
  expect(service.loadStatuses).toHaveBeenCalledTimes(1);
  expect(service.getServerStatus).not.toHaveBeenCalled();
});

describe('adding a server never replaces one with the same name (#1551)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    service.loadServerConfigs.mockResolvedValue([existing]);
    service.getServerStatus.mockResolvedValue({ status: 'connected' } as never);
    service.loadStatuses.mockResolvedValue({ search: { status: 'connected' } });
  });

  it('shows a server whose name is in use beside the other one, under the name it was saved with', async () => {
    service.createServerConfig.mockResolvedValue({
      success: true, data: { ...sameName, name: 'search-2', givenName: 'search' } as MCPServerConfig,
    });
    const { result } = await renderLoaded();

    let added: Awaited<ReturnType<typeof result.current.addServer>> | undefined;
    await act(async () => { added = await result.current.addServer(sameName); });

    expect(added).toEqual({ ok: true, savedAs: 'search-2' });
    expect(service.getServerStatus).toHaveBeenLastCalledWith('search-2');
    expect(result.current.servers).toMatchObject([
      { name: 'search', command: 'node', env: { KEY: 'kept' }, status: 'connected' },
      { name: 'search-2', shownName: 'search (search-2)', command: 'python', status: 'connected' },
    ]);
  });

  it('shows a new server only after it was saved', async () => {
    const fresh = { ...sameName, name: 'other' } as MCPServerConfig;
    service.createServerConfig.mockResolvedValue({ success: true, data: fresh });
    const { result } = await renderLoaded();

    let added: Awaited<ReturnType<typeof result.current.addServer>> | undefined;
    await act(async () => { added = await result.current.addServer(fresh); });

    expect(added).toEqual({ ok: true, savedAs: 'other' });
    expect(service.createServerConfig).toHaveBeenCalledWith(fresh);
    expect(result.current.servers.map((s) => s.name)).toEqual(['search', 'other']);
    expect(result.current.connectingServers.has('other')).toBe(false);
  });
});

it('reads the apps at once after the password, when FLUJO was locked before', async () => {
  jest.useFakeTimers();
  installChangeStream();
  const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  try {
    service.loadServerConfigs.mockResolvedValue({ error: 'encryption_locked' } as never);
    service.getServerStatus.mockResolvedValue({ status: 'connected' } as never);
    const { result } = renderHook(() => useServerStatus());
    await passTime(5 * 60_000);
    expect(result.current.loadError).toBe('encryption_locked');

    service.loadServerConfigs.mockResolvedValue([existing]);
    window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
    await passTime(100);
    expect(result.current).toMatchObject({ loadError: null, isLoading: false, servers: [{ name: 'search' }] });
  } finally {
    jest.useRealTimers();
  }
});

it('shows the new name at once when a person renames an app of another machine', async () => {
  const saved = { ...existing, name: 'github-studio-pc', shownName: 'github · Studio PC' } as MCPServerConfig;
  service.loadServerConfigs.mockResolvedValue([saved]);
  service.getServerStatus.mockResolvedValue({ status: 'connected' } as never);
  service.updateServerConfig.mockResolvedValue({ success: true, data: saved });
  const { result } = await renderLoaded();

  await act(async () => { await result.current.updateServer({ ...saved, alwaysOn: true } as MCPServerConfig); });
  expect(result.current.servers[0].shownName).toBe('github · Studio PC');
  service.updateServerConfig.mockResolvedValue({ success: true, data: { ...saved, name: 'My GitHub', shownName: undefined } as MCPServerConfig });
  await act(async () => { await result.current.updateServer({ ...saved, name: 'My GitHub' }, saved.name); });
  expect(result.current.servers[0]).toMatchObject({ name: 'My GitHub', shownName: undefined });
});

it('keeps the saved app when a person may not change what it starts (#1970)', async () => {
  service.loadServerConfigs.mockResolvedValue([existing]);
  service.loadStatuses.mockResolvedValue({ search: { status: 'connected' } });
  service.getServerStatus.mockResolvedValue({ status: 'connected' } as never);
  service.updateServerConfig.mockResolvedValue({ success: false, error: 'Ask an admin.', hostAccessRequired: true });
  const { result } = await renderLoaded();

  let updated: Awaited<ReturnType<typeof result.current.updateServer>> | undefined;
  await act(async () => { updated = await result.current.updateServer({ ...existing, name: 'renamed', command: 'sh' } as MCPServerConfig, 'search'); });
  expect(updated).toEqual({ ok: false, hostAccessRequired: true, error: 'Ask an admin.' });
  expect(result.current.servers[0]).toMatchObject({ name: 'search', command: 'node', status: 'connected' });

  await act(async () => { updated = await result.current.saveEnv('search', { KEY: 'other' }); });
  expect(updated).toMatchObject({ ok: false, hostAccessRequired: true });
  expect(result.current.servers[0]).toMatchObject({ env: { KEY: 'kept' } });
});
