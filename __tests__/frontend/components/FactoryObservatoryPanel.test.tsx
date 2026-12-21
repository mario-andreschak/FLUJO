import { render, screen } from '@testing-library/react';
import FactoryObservatoryPanel from '@/frontend/components/Waves/FactoryObservatoryPanel';

const originalFetch = global.fetch;

/** The chat teams list (#1706) is asked for separately; everything else goes to `fetcher`. */
function withChatTeams(fetcher: jest.Mock, teams: unknown[]): typeof fetch {
  return ((url: string, init?: RequestInit) => url === '/api/ultrateam'
    ? Promise.resolve({ ok: true, json: async () => ({ teams }) })
    : url === '/api/factory-observatory?fleets'
      ? Promise.resolve({ ok: false, json: async () => ({ error: 'FACTORY_NOT_CONFIGURED' }) })
      : fetcher(url, init)) as unknown as typeof fetch;
}

afterEach(() => { global.fetch = originalFetch; });

test('shows actual FACTORY cells and marks stale data when refresh fails', async () => {
  const fetcher = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ factoryId: 'world-swarm', observedAt: '2026-10-08T00:00:00.000Z',
      revision: 42, mission: 'Run SAVIA', status: 'active', unresolvedEffects: 0,
      cells: [
        { id: 'root', parentId: null, depth: 0, role: 'coordinator', status: 'ready', purpose: 'Run SAVIA' },
        { id: 'lead', parentId: 'root', depth: 1, role: 'coordinator', status: 'ready', purpose: 'Lead' },
      ], tasks: [{ id: 'case-1', owner: 'lead', status: 'running', projectId: 'savia' }] }) })
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'FACTORY_UNAVAILABLE' }) });
  global.fetch = withChatTeams(fetcher, []);
  render(<FactoryObservatoryPanel />);
  expect(await screen.findByText('Run SAVIA · 2 cells · 1 task · 0 unresolved effects')).toBeInTheDocument();
  expect(screen.getByText('lead')).toBeInTheDocument();
  expect(screen.getByText('1 task')).toBeInTheDocument();
  screen.getByRole('button', { name: 'Refresh' }).click();
  expect(await screen.findByText(/Showing the last received snapshot/)).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith('/api/factory-observatory', { cache: 'no-store' });
});

test('without FACTORY settings shows only the chat teams, live from their own boards (#1706)', async () => {
  const fetcher = jest.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'FACTORY_NOT_CONFIGURED' }) });
  global.fetch = withChatTeams(fetcher, [{
    teamId: 'team-a-12345678', conversationId: 'chat-1', goal: 'Write a guide for bakers', status: 'working', createdAt: 1,
    members: [{ name: 'ana', role: 'builder', state: 'working', childConversationId: 'c-ana', turns: 1, unread: 0 }],
    tasks: [{ taskId: 'part-1', title: 'Part one', assignee: 'ana', reviewer: 'rita', status: 'running', column: 'doing' }],
    messages: [],
  }]);
  render(<FactoryObservatoryPanel />);
  expect(await screen.findByText('Write a guide for bakers')).toBeInTheDocument();
  expect(screen.getByText('ana · builder · working')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', '/chat?conversation=chat-1');
  expect(screen.queryByText('FACTORY swarm')).not.toBeInTheDocument();
  expect(screen.queryByText(/FACTORY is not configured/)).not.toBeInTheDocument();
});

test('shows clear local-only messages when /api/ultrateam or /api/factory-observatory answers 403', async () => {
  global.fetch = jest.fn(async (url: string) => {
    if (url === '/api/ultrateam') return { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) };
    if (url === '/api/factory-observatory?fleets') return { ok: false, status: 503, json: async () => ({ error: 'FACTORY_NOT_CONFIGURED' }) };
    return { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) };
  }) as unknown as typeof fetch;
  render(<FactoryObservatoryPanel />);
  expect(await screen.findByText('Chat teams are only available on the computer running FLUJO.')).toBeInTheDocument();
  expect(await screen.findByText('FACTORY view is only available on the computer running FLUJO or through the owner’s sign-in gate.')).toBeInTheDocument();
  expect(screen.queryByText('FACTORY is unavailable.')).not.toBeInTheDocument();
});
