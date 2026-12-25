import { act, renderHook, waitFor } from '@testing-library/react';
import { useServerStatus } from '@/frontend/hooks/useServerStatus';
import { mcpService } from '@/frontend/services/mcp';

jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: jest.fn(), loadStatuses: jest.fn() } }));
const service = jest.mocked(mcpService);

const search = { name: 'search', transport: 'stdio', command: 'node', args: ['search.js'], env: {}, disabled: false };
const mail = { name: 'mail', transport: 'streamable', serverUrl: 'https://mail.example/mcp', env: {}, disabled: false };

beforeEach(() => jest.resetAllMocks());

it('reads how all apps are doing with one question', async () => {
  service.loadServerConfigs.mockResolvedValue([search, mail] as never);
  service.loadStatuses.mockResolvedValue({ search: { status: 'connected' }, mail: { status: 'error', message: 'No answer' } });
  const { result } = renderHook(() => useServerStatus());
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.servers.map(({ name, status, path, error }) => [name, status, path, error])).toEqual([
    ['search', 'connected', 'search.js', undefined], ['mail', 'error', 'https://mail.example/mcp', 'No answer'],
  ]);
  expect(service.loadStatuses).toHaveBeenCalledTimes(1);

  service.loadStatuses.mockResolvedValue({ search: { status: 'connected' }, mail: { status: 'connected' } });
  await act(() => result.current.refreshStatuses());
  expect(result.current.servers[1]).toMatchObject({ status: 'connected', error: undefined });
});

it('still shows the apps when nobody can say how they are doing', async () => {
  service.loadServerConfigs.mockResolvedValue([search] as never);
  service.loadStatuses.mockResolvedValue(undefined);
  const { result } = renderHook(() => useServerStatus());
  await waitFor(() => expect(result.current.servers).toHaveLength(1));
  expect(result.current.loadError).toBeNull();
});

it('says why the apps could not be read', async () => {
  service.loadServerConfigs.mockResolvedValue({ error: 'The file is locked' } as never);
  service.loadStatuses.mockResolvedValue({});
  const { result } = renderHook(() => useServerStatus());
  await waitFor(() => expect(result.current.loadError).toBe('The file is locked'));
});

it('shows the apps before any of them has answered', async () => {
  const apps = Array.from({ length: 200 }, (_, index) => ({ ...search, name: `app-${index}`, disabled: index === 0 }));
  service.loadServerConfigs.mockResolvedValue(apps as never);
  let answer!: (statuses: Awaited<ReturnType<typeof mcpService.loadStatuses>>) => void;
  service.loadStatuses.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  const { result } = renderHook(() => useServerStatus());
  await waitFor(() => expect(result.current.servers).toHaveLength(200));
  expect(result.current.isLoading).toBe(false);
  expect(result.current.servers.slice(0, 2).map(({ status }) => status)).toEqual(['disconnected', 'connecting']);
  await act(async () => answer({ 'app-7': { status: 'error', message: 'It stopped.' } }));
  expect(result.current.servers[7]).toMatchObject({ status: 'error', error: 'It stopped.' });
  expect(service.loadStatuses).toHaveBeenCalledTimes(1);
});
