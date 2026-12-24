import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => {
  const router = {
    push: (url: string) => window.history.pushState({}, '', url),
    replace: (url: string) => window.history.replaceState({}, '', url),
    back: () => window.history.replaceState({}, '', '/flows'),
  };
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(window.location.search) };
});
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas', () => ({ Canvas: () => null }));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/NodePalette', () => ({ NodePalette: () => null }));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowValidationButton', () => ({ FlowValidationButton: () => null }));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowAssistanceDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/MCPNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/StartNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FinishNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/EdgePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SubflowNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ResourceNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SignalNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/TriggerNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/StaticNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/GenerateFlowDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Flow/FlowDashboard', () => ({
  __esModule: true,
  default: ({ flows }: { flows: Array<{ id: string; name: string }> }) => (
    <ul aria-label="Agents">{flows.map(flow => <li key={flow.id}>{flow.name}</li>)}</ul>
  ),
}));
jest.mock('@/frontend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => ({ error: 'not reachable' }) } }));
jest.mock('@/frontend/services/model', () => ({ modelService: { loadModels: async () => [] } }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

import FlowsPage from '@/app/flows/page';

type StoredFlow = { id: string; name: string; updatedAt: number };

/** Reads and saves at once when asked, like the server; the test decides when each answer arrives. */
function startServer() {
  const stored = new Map<string, StoredFlow>();
  const requests: Array<{ method: string; answer: () => Promise<void>; lose: () => Promise<void> }> = [];
  let version = 0;
  global.fetch = jest.fn((url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/flow')) return Promise.reject(new Error(`Not part of this test: ${url}`));
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      const flow = { ...JSON.parse(String(init.body)), updatedAt: ++version } as StoredFlow;
      stored.set(flow.id, flow);
    }
    const body = method === 'GET' ? [...stored.values()] : [...stored.values()].at(-1);
    return new Promise((resolve, reject) => {
      requests.push({
        method,
        answer: () => act(async () => resolve({ ok: true, status: 200, json: async () => body })),
        lose: () => act(async () => reject(new Error('Connection lost'))),
      });
    });
  }) as unknown as typeof fetch;
  return {
    /** The oldest request of this kind that has no answer yet. */
    next: (method: string) => {
      const index = requests.findIndex(request => request.method === method);
      if (index < 0) throw new Error(`No ${method} is waiting`);
      return requests.splice(index, 1)[0];
    },
    waiting: () => requests.map(request => request.method),
  };
}

const rename = (name: string) => fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: name } });
const pressSave = () => act(async () => { fireEvent.keyDown(document, { key: 's', ctrlKey: true }); });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

describe('saving an agent on the Agents page', () => {
  const realFetch = global.fetch;
  let server: ReturnType<typeof startServer>;

  beforeEach(async () => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/flows');
    server = startServer();
    render(<FlowsPage />);
    await server.next('GET').answer();
    await press('Start simple');
    while (server.waiting().length > 0) await server.next('GET').answer();
  });
  afterEach(() => { global.fetch = realFetch; });

  it('never puts an older version back when the list was asked for before the newest save', async () => {
    rename('first');
    await pressSave();
    rename('second');
    await pressSave();
    await server.next('POST').answer();
    expect(server.waiting().sort()).toEqual(['GET', 'PUT']);

    const olderList = server.next('GET');
    await server.next('PUT').answer();
    await olderList.answer();
    expect(title()).toBe('second');

    await server.next('GET').answer();
    expect(title()).toBe('second');
    expect(screen.getByLabelText('Agent name')).toHaveValue('second');
    await press('Back to my agents');
    expect(screen.getByRole('list', { name: 'Agents' })).toHaveTextContent(/^second$/);
  });

  it('keeps the editor open when the list cannot be loaded after a save', async () => {
    rename('first');
    await pressSave();
    await server.next('POST').answer();
    rename('second');
    await server.next('GET').lose();

    expect(screen.getByLabelText('Agent name')).toHaveValue('second');
    expect(title()).toBe('first');
  });

  it('says that a new agent was saved, not discarded, after "Save changes" on the way out', async () => {
    rename('first');
    await press('Back to my agents');
    await press('Save changes');
    await server.next('POST').answer();

    expect(screen.getByRole('list', { name: 'Agents' })).toHaveTextContent(/^first$/);
    expect(screen.getByText('Agent saved.')).toBeInTheDocument();
  });

  it('says that a new agent was discarded after "Discard changes"', async () => {
    rename('first');
    await press('Back to my agents');
    await press('Discard changes');

    expect(screen.getByRole('list', { name: 'Agents' })).toBeEmptyDOMElement();
    expect(screen.getByText('Generated draft discarded.')).toBeInTheDocument();
  });
});
