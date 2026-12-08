import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockLoadFlows = jest.fn();
const mockDeleteFlow = jest.fn();
const mockAddFlow = jest.fn();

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
    addFlow: (...args: unknown[]) => mockAddFlow(...args),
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
  default: ({ flows, onDeleteFlow, onCopyFlow }: {
    flows: Array<{ id: string; name: string }>;
    onDeleteFlow: (flowId: string) => void;
    onCopyFlow: (flowId: string) => void;
  }) => (
    <ul>
      {flows.map(flow => (
        <li key={flow.id}>
          {flow.name}
          <button type="button" onClick={() => onDeleteFlow(flow.id)}>Delete {flow.name}</button>
          <button type="button" onClick={() => onCopyFlow(flow.id)}>Copy {flow.name}</button>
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
import { personaReturnPath } from '@/frontend/utils/personaReturnPath';

const flow = { id: 'writer', name: 'Writer', nodes: [], edges: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('clicking too fast on the agent list (#1509)', () => {
  beforeEach(() => {
    mockLoadFlows.mockReset().mockResolvedValue([flow]);
    mockDeleteFlow.mockReset();
    mockAddFlow.mockReset();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/flows');
  });

  it('sends one delete while the first is still on its way', async () => {
    const answer = deferred<{ success: boolean }>();
    mockDeleteFlow.mockReturnValue(answer.promise);
    render(<FlowsPage />);
    const button = await screen.findByRole('button', { name: 'Delete Writer' });
    fireEvent.click(button);
    fireEvent.click(button);
    // Deleting asks first (#1510); a double click on the answer still sends one delete.
    const question = await screen.findByRole('dialog', { name: 'Delete “Writer”?' });
    const confirm = within(question).getByRole('button', { name: 'Delete agent' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    answer.resolve({ success: true });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Writer' })).not.toBeInTheDocument());
    expect(mockDeleteFlow).toHaveBeenCalledTimes(1);
  });

  it('makes one copy when Duplicate is double-clicked or clicked again while saving', async () => {
    const saved = deferred<{ success: boolean }>();
    mockAddFlow.mockReturnValue(saved.promise);
    render(<FlowsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy Writer' }));
    const dialog = await screen.findByRole('dialog');
    const copy = within(dialog).getByRole('button', { name: 'Duplicate' });
    fireEvent.click(copy, { detail: 1 });
    fireEvent.click(copy, { detail: 2 });
    fireEvent.click(copy, { detail: 1 });
    saved.resolve({ success: true });
    await waitFor(() => expect(mockAddFlow).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockAddFlow).toHaveBeenCalledTimes(1);
  });
});

describe('the Persona return link on the agent editor (#1509)', () => {
  it.each([
    ['/personas/jim', '/personas/jim'],
    ['/personas/jim/settings?tab=core#top', '/personas/jim/settings?tab=core#top'],
    ['/personas/../api/flow', null],
    ['/personas/%2e%2e/api/flow', null],
    ['//evil.example/personas/x', null],
    [String.raw`/personas\..\api`, null],
    [String.raw`/\evil.example/personas/x`, null],
    ['javascript:alert(1)', null],
    ['https://evil.example/personas/x', null],
    ['/personas/', null],
    [null, null],
  ])('%s → %s', (requested, expected) => {
    expect(personaReturnPath(requested)).toBe(expected);
  });
});
