/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { ReactFlowProvider, type Node, type NodeProps } from '@xyflow/react';
import { render, screen } from '@testing-library/react';
import { buildSimpleMap, type MapAgentData } from '@/frontend/components/automations/plan/mapGraph';
import { MapAgentNode } from '@/frontend/components/automations/plan/MapNodes';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { wordsIn } from './automations';

it('names steps nobody has named in the words of the person', () => {
  localStorage.setItem('flujo.locale', 'de');
  const step = (id: string, type: string, label: string) => ({ id, type, position: { x: 0, y: 0 }, data: { type, label } });
  const map = {
    flows: [{ flow: { id: 'a', name: 'Autor', nodes: [step('1', 'start', 'Start Node'), step('2', 'process', 'Process Node'), step('3', 'process', 'Prüfen')], edges: [] }, packageNames: [], executionIds: [], waveIds: [], componentIds: [] }],
    executions: [], relations: [], waves: [],
  } as unknown as AutomationMapResponse;
  const card = buildSimpleMap(map, undefined, wordsIn('de')).nodes.find(({ type }) => type === 'mapAgent')!;
  render(<I18nProvider><ReactFlowProvider><MapAgentNode {...{ id: card.id, data: card.data } as unknown as NodeProps<Node<MapAgentData>>} /></ReactFlowProvider></I18nProvider>);
  expect(screen.getByText('KI → Prüfen')).toBeInTheDocument();
});
