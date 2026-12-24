/** @jest-environment node */
import { buildFlowToolDescription } from '@/backend/execution/flow/buildHandoffDescription';
import { flowService } from '@/backend/services/flow/index';
import type { Flow } from '@/shared/types/flow';
import { MAX_HANDOFF_DESCRIPTION_CHARS } from '@/shared/utils/handoffDescription';

jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn() } }));
jest.mock('@/backend/services/model', () => ({ modelService: { getModel: jest.fn(async () => null) } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { getServerStatus: jest.fn(async () => undefined) } }));

const getFlow = jest.mocked(flowService.getFlow);

function flowUsing(id: string, others: string[]): Flow {
  const nodes = others.map(other => ({ id: `to-${other}`, type: 'subflow', position: { x: 0, y: 0 },
    data: { label: `Ask ${other}`, type: 'subflow', properties: { subflowId: other } } }));
  return { id, name: `Agent ${id}`, edges: [], nodes } as unknown as Flow;
}

it('describes forty agents that all use each other by visiting each one once', async () => {
  const ids = Array.from({ length: 40 }, (_, index) => `a${index}`);
  const flows = new Map(ids.map((id, index) => [id, flowUsing(id, [1, 2, 3].map(step => ids[(index + step) % ids.length]))]));
  const looks = new Map<string, number>();
  for (const [id, flow] of flows) {
    const { nodes } = flow;
    Object.defineProperty(flow, 'nodes', { get: () => { looks.set(id, (looks.get(id) ?? 0) + 1); return nodes; } });
  }
  getFlow.mockImplementation(async id => flows.get(id) ?? null);

  const text = await buildFlowToolDescription(flows.get('a0')!);

  expect(text).toContain('Runs the FLUJO flow "Agent a0".');
  expect(text).toContain('Runs the subflow "Agent a1", which contains:');
  expect(text.length).toBeLessThanOrEqual(MAX_HANDOFF_DESCRIPTION_CHARS);
  expect([...looks.values()]).toEqual(Array(40).fill(1));
});

it('describes a helper that two steps use once, and only names it the second time', async () => {
  const flows = new Map([['top', flowUsing('top', ['left', 'right'])], ['left', flowUsing('left', ['shared'])],
    ['right', flowUsing('right', ['shared'])], ['shared', flowUsing('shared', [])]]);
  getFlow.mockImplementation(async id => flows.get(id) ?? null);

  const text = await buildFlowToolDescription(flows.get('top')!);

  expect(text.match(/Runs the subflow "Agent shared", which contains:/g)).toHaveLength(1);
  expect(text.match(/Runs the subflow "Agent shared" \(described above\)\./g)).toHaveLength(1);
});
