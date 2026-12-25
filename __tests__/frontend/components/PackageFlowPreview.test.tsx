import { fireEvent, render, screen } from '@testing-library/react';
import PackageFlowPreview from '@/frontend/components/Packages/PackageFlowPreview';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { PackageFlowInfo } from '@/shared/types/package/install';

jest.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ReactFlow: () => <div data-testid="map" />,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes', () => ({ nodeTypes: {}, edgeTypes: {} }));

const agent: PackageFlowInfo = {
  localId: 'writer', name: 'Writer', effectiveName: 'Writer', nodeCount: 2, edgeCount: 0,
  nodeSummary: [{ id: 'a', type: 'process', label: 'Write the summary' }, { id: 'b', type: 'human', label: 'Human step' }],
  graph: { nodes: [{ id: 'a', type: 'process', position: { x: 0, y: 0 }, data: {} }], edges: [] },
};
const show = (flow: PackageFlowInfo) => render(<I18nProvider><PackageFlowPreview flow={flow} /></I18nProvider>);

describe('PackageFlowPreview', () => {
  it('shows the steps of an agent as a map or as a list, in the words of the app', () => {
    show(agent);
    expect(screen.getByRole('img', { name: 'Map of Writer' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Show as a list' }));
    expect(screen.getByRole('list', { name: 'Steps of Writer' })).toHaveTextContent('Write the summary · AIAsk me');

    fireEvent.click(screen.getByRole('button', { name: 'Show as a map' }));
    expect(screen.getByTestId('map')).toBeVisible();
  });

  it('lists the steps when they cannot be drawn', () => {
    show({ ...agent, graph: null, graphError: 'invalid' });
    expect(screen.getByRole('list', { name: 'Steps of Writer' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show as a map' })).toBeNull();
  });
});
