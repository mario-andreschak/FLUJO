import { startEachOther, whatStarts } from '@/frontend/components/automations/plan/whatStarts';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';

const agent = (id: string, executionIds: string[] = [], owner?: string) => ({
  flow: { id, name: `Agent ${id}`, nodes: [{ id: 'inner' }], edges: [], ...(owner ? { personaOwnership: { personaId: owner, kind: 'core' } } : {}) },
  packageNames: [], executionIds, waveIds: [], componentIds: [],
});
const runs = (executionId: string, flowId: string) => ({ executionId, flowId });
const calls = (parentFlowId: string, childFlowId: string) => ({ id: `${parentFlowId}>${childFlowId}`, kind: 'subflow', parentFlowId, childFlowId });
const starts = (producerFlowId: string, consumerFlowId: string) => ({ id: `${producerFlowId}-${consumerFlowId}`, kind: 'completion', producerFlowId, consumerFlowId });
const mapOf = (map: unknown) => map as AutomationMapResponse;
const nameOf = (id: string) => ({ jim: 'Jim' })[id];

it('shows what starts by itself, what starts it and what follows, and nothing that only a person starts', () => {
  const map = whatStarts(mapOf({
    flows: [agent('mail', ['1']), agent('helper'), agent('helperOfHelper'), agent('byHand'), agent('source'), agent('then', ['2'])],
    executions: [runs('1', 'mail'), runs('2', 'then')],
    relations: [calls('mail', 'helper'), calls('helper', 'helperOfHelper'), starts('source', 'then'), calls('byHand', 'helper')],
  }), nameOf);
  expect(map.flows.map(({ flow }) => flow.id)).toEqual(['mail', 'helper', 'helperOfHelper', 'source', 'then']);
  expect(map.relations.map(({ id }) => id)).toEqual(['mail>helper', 'helper>helperOfHelper', 'source-then']);
  expect(startEachOther(map)).toBe(true);
});

it('shows an agent with memory under its name and without its parts', () => {
  const map = whatStarts(mapOf({
    flows: [agent('jim', ['1'], 'p1'), agent('partOfJim', [], 'p1')], executions: [runs('1', 'jim')], relations: [calls('jim', 'partOfJim')],
  }), nameOf);
  expect(map.flows.map(({ flow }) => [flow.name, flow.nodes])).toEqual([['Jim', []]]);
  expect(map.relations).toEqual([]);
  expect(startEachOther(map)).toBe(false);
});

it('shows an agent with memory that another one waits for, also when it has no automation itself', () => {
  const map = whatStarts(mapOf({
    flows: [agent('jim', [], 'p1'), agent('partOfJim', [], 'p1'), agent('then', ['2'])], executions: [runs('2', 'then')], relations: [starts('jim', 'then')],
  }), nameOf);
  expect(map.flows.map(({ flow }) => flow.name)).toEqual(['Jim', 'Agent then']);
  expect(startEachOther(map)).toBe(true);
});

it('knows that calling a helper starts no automation', () => {
  const map = whatStarts(mapOf({ flows: [agent('a', ['1']), agent('b')], executions: [runs('1', 'a')], relations: [calls('a', 'b')] }), nameOf);
  expect(startEachOther(map)).toBe(false);
});
