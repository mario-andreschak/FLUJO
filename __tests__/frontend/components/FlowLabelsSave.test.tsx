import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockLoadFlows = jest.fn();
const mockUpdateFlow = jest.fn();
const mockSetFlowLabels = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    loadFlows: (...args: unknown[]) => mockLoadFlows(...args),
    createNewFlow: jest.fn(),
    addFlow: jest.fn(),
    updateFlow: (...args: unknown[]) => mockUpdateFlow(...args),
    setFlowLabels: (...args: unknown[]) => mockSetFlowLabels(...args),
    deleteFlow: jest.fn(),
  },
}));

jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return { __esModule: true, default: React.forwardRef(function MockFlowBuilder() { return <div />; }) };
});

jest.mock('@/frontend/components/Flow/FlowDashboard', () => ({
  __esModule: true,
  default: ({ flows, onToggleFavorite, onSetFolder }: {
    flows: Array<{ id: string; name: string; favorite?: boolean; folder?: string; description?: string }>;
    onToggleFavorite: (flowId: string) => void;
    onSetFolder: (flowId: string, folder: string | undefined) => void;
  }) => (
    <ul>
      {flows.map(flow => (
        <li key={flow.id} data-testid={`card-${flow.id}`}>
          {`${flow.name} | ${flow.description ?? ''} | ${flow.favorite ? 'starred' : 'plain'} | ${flow.folder ?? 'no folder'}`}
          <button type="button" onClick={() => onToggleFavorite(flow.id)}>Star {flow.name}</button>
          <button type="button" onClick={() => onSetFolder(flow.id, ' Work ')}>File {flow.name}</button>
          <button type="button" onClick={() => onSetFolder(flow.id, '  ')}>Unfile {flow.name}</button>
        </li>
      ))}
    </ul>
  ),
}));

jest.mock('@/frontend/components/Flow/FlowManager/GenerateFlowDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/shared/PageHeader', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <header><h1>{title}</h1></header>,
}));
jest.mock('@/frontend/utils/navigationGuard', () => ({ setNavigationGuard: jest.fn(), clearNavigationGuard: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

import FlowsPage from '@/app/flows/page';

const loaded = { id: 'writer', name: 'Writer', description: 'old prompt', nodes: [], edges: [], updatedAt: 1 };
const savedElsewhere = { ...loaded, description: 'saved in another tab', updatedAt: 2 };

describe('starring or filing an agent on the Agents page (#1555)', () => {
  beforeEach(() => {
    mockLoadFlows.mockReset().mockResolvedValue([loaded]);
    mockUpdateFlow.mockReset().mockResolvedValue({ success: true });
    mockSetFlowLabels.mockReset();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/flows');
  });

  it('sends only the star, never the agent as the page loaded it', async () => {
    mockSetFlowLabels.mockResolvedValue({ success: true, flow: { ...savedElsewhere, favorite: true, updatedAt: 3 } });
    render(<FlowsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Star Writer' }));

    await waitFor(() => expect(screen.getByTestId('card-writer')).toHaveTextContent('saved in another tab | starred'));
    expect(mockSetFlowLabels).toHaveBeenCalledWith('writer', { favorite: true });
    expect(mockUpdateFlow).not.toHaveBeenCalled();
  });

  it('sends only the folder, and an empty folder name moves the agent out of its folder', async () => {
    mockSetFlowLabels.mockResolvedValue({ success: true, flow: { ...savedElsewhere, folder: 'Work', updatedAt: 3 } });
    render(<FlowsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'File Writer' }));

    await waitFor(() => expect(screen.getByTestId('card-writer')).toHaveTextContent('saved in another tab | plain | Work'));
    expect(mockSetFlowLabels).toHaveBeenCalledWith('writer', { folder: 'Work' });

    mockSetFlowLabels.mockResolvedValue({ success: true, flow: { ...savedElsewhere, updatedAt: 4 } });
    fireEvent.click(screen.getByRole('button', { name: 'Unfile Writer' }));
    await waitFor(() => expect(screen.getByTestId('card-writer')).toHaveTextContent('no folder'));
    expect(mockSetFlowLabels).toHaveBeenLastCalledWith('writer', { folder: null });
    expect(mockUpdateFlow).not.toHaveBeenCalled();
  });
});
