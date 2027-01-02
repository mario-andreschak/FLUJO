/** @jest-environment ./jest.environment.jsdom.cjs */
import { renderHook } from '@testing-library/react';
import { useMapSteps } from '@/frontend/components/Agents/map/useMapSteps';
import type { Flow } from '@/shared/types/flow';

const step = (id: string, type: string) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties: {} } });
const lines = (edges: object[]) => {
  const agent = { id: 'a', name: 'A', nodes: [step('start', 'start'), step('ai', 'process'), step('app', 'mcp'), step('notes', 'resource')], edges } as unknown as Flow;
  const nameOf = ({ id }: { id: string }) => id;
  return renderHook(() => useMapSteps({ agent, nameOf, change: jest.fn() })).result.current.edges;
};

it('draws what a program connected, also when it left out how it looks and where it is fastened', () => {
  expect(lines([
    { id: '1', source: 'start', target: 'ai' },
    { id: '2', source: 'ai', target: 'app' },
    { id: '3', source: 'notes', target: 'ai' },
    { id: '4', source: 'ai', target: 'notes' },
  ])).toEqual([
    expect.objectContaining({ type: 'custom', sourceHandle: 'start-bottom', targetHandle: 'process-top' }),
    expect.objectContaining({ type: 'mcpEdge', sourceHandle: 'process-right-mcp', targetHandle: 'mcp-left' }),
    expect.objectContaining({ type: 'resourceEdge', sourceHandle: 'resource-out', targetHandle: 'process-left-resource' }),
    expect.objectContaining({ type: 'resourceEdge', sourceHandle: 'process-right-resource', targetHandle: 'resource-in' }),
  ]);
});

it('keeps where a line is fastened, and leaves out lines to steps that are gone', () => {
  expect(lines([
    { id: '1', source: 'ai', sourceHandle: 'process-left-mcp', target: 'app', targetHandle: 'mcp-right', type: 'custom' },
    { id: '2', source: 'ai', target: 'gone' },
  ])).toEqual([expect.objectContaining({ id: '1', type: 'mcpEdge', sourceHandle: 'process-left-mcp', targetHandle: 'mcp-right' })]);
});
