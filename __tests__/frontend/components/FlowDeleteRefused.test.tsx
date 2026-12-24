import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockLoadFlows = jest.fn();
const mockDeleteFlow = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (url: string) => window.history.pushState({}, '', url),
    replace: (url: string) => window.history.replaceState({}, '', url),
    back: jest.fn(),
  }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    loadFlows: (...args: unknown[]) => mockLoadFlows(...args),
    createNewFlow: jest.fn(),
    addFlow: jest.fn(),
    updateFlow: jest.fn(),
    deleteFlow: (...args: unknown[]) => mockDeleteFlow(...args),
  },
}));

jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: React.forwardRef(function MockFlowBuilder() {
      return <div data-testid="flow-builder" />;
    }),
  };
});

jest.mock('@/frontend/components/Flow/FlowDashboard', () => ({
  __esModule: true,
  default: ({ flows, onDeleteFlow }: {
    flows: Array<{ id: string; name: string }>;
    onDeleteFlow: (flowId: string) => void;
  }) => (
    <ul>
      {flows.map(flow => (
        <li key={flow.id}>
          {flow.name}
          <button type="button" onClick={() => onDeleteFlow(flow.id)}>Delete {flow.name}</button>
        </li>
      ))}
    </ul>
  ),
}));

jest.mock('@/frontend/components/Flow/FlowManager/GenerateFlowDialog', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/frontend/components/shared/PageHeader', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <header><h1>{title}</h1></header>,
}));

jest.mock('@/frontend/utils/navigationGuard', () => ({
  setNavigationGuard: jest.fn(),
  clearNavigationGuard: jest.fn(),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

import FlowsPage from '@/app/flows/page';

const flow = { id: 'bound-flow', name: 'Bound flow', nodes: [], edges: [] };
const replacement = { id: 'new-flow', name: 'New flow', nodes: [], edges: [] };

async function clickDelete() {
  const button = await screen.findByRole('button', { name: 'Delete Bound flow' });
  await act(async () => {
    fireEvent.click(button);
  });
}

describe('deleting a flow from the flow list', () => {
  beforeEach(() => {
    mockLoadFlows.mockReset().mockResolvedValue([flow, replacement]);
    mockDeleteFlow.mockReset();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/flows');
  });

  it('deletes immediately without a question or replacement dialog', async () => {
    mockDeleteFlow.mockResolvedValue({
      success: true,
      trashId: 'trash-flow',
      counts: { runningCopies: 0, needsReplacement: 1, automations: 0, flows: 0 },
    });
    render(<FlowsPage />);

    await clickDelete();

    await waitFor(() => expect(mockDeleteFlow).toHaveBeenCalledWith('bound-flow'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete Bound flow' })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(screen.getByText('Deleted. 1 place needs a replacement.')).toBeInTheDocument();
  });

  it('keeps the flow and shows the reason when the server fails', async () => {
    const reason = 'The flow could not be deleted.';
    mockDeleteFlow.mockResolvedValue({ success: false, error: reason });
    render(<FlowsPage />);

    await clickDelete();

    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    expect(screen.getByRole('button', { name: 'Delete Bound flow' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not ask for choices if an old server answers with usage', async () => {
    mockDeleteFlow.mockResolvedValue({
      success: false,
      error: 'in use',
      usage: { flowId: flow.id, flowName: flow.name, uses: [], copySources: [] },
    });
    render(<FlowsPage />);

    await clickDelete();

    expect(await screen.findByRole('alert')).toHaveTextContent('in use');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockDeleteFlow).toHaveBeenCalledTimes(1);
  });

  it('starts only one delete when the button is double-clicked', async () => {
    let finish!: () => void;
    mockDeleteFlow.mockImplementation(() => new Promise(resolve => {
      finish = () => resolve({ success: true });
    }));
    render(<FlowsPage />);

    const button = await screen.findByRole('button', { name: 'Delete Bound flow' });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    await waitFor(() => expect(mockDeleteFlow).toHaveBeenCalledTimes(1));
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Bound flow' })).not.toBeInTheDocument());
  });
});
