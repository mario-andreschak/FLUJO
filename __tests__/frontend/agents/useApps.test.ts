/** @jest-environment ./jest.environment.jsdom.cjs */

import { act, renderHook } from '@testing-library/react';
import { useApps } from '@/frontend/components/Agents/useAgentsData';
import { mcpService } from '@/frontend/services/mcp';
import { installChangeStream } from '../../helpers/changeStream';

jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: jest.fn(), loadStatuses: jest.fn(), listServerTools: jest.fn() } }));
const service = jest.mocked(mcpService);

const saved = Array.from({ length: 200 }, (_, index) => ({ name: `app-${index}`, transport: 'stdio', command: 'node', args: [], env: {}, disabled: false }));

afterEach(() => jest.useRealTimers());

it('offers every saved app at once, asks none of them, and hears of a new one', async () => {
  jest.useFakeTimers();
  const stream = installChangeStream();
  service.loadServerConfigs.mockResolvedValue(saved.slice(1) as never);
  const { result } = renderHook(() => useApps());
  await act(() => jest.advanceTimersByTimeAsync(0));
  expect(result.current.apps).toHaveLength(199);

  service.loadServerConfigs.mockResolvedValue(saved as never);
  stream.open()[0].hello();
  stream.changed('servers');
  await act(() => jest.advanceTimersByTimeAsync(5_000));
  expect(result.current.apps).toHaveLength(200);
  expect(service.loadStatuses).not.toHaveBeenCalled();
  expect(service.listServerTools).not.toHaveBeenCalled();
});
