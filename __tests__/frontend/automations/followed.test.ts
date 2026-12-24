import { followedFrom } from '@/frontend/components/automations/plan/followed';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';

const after = (id: string, producerExecutionId: string | undefined, producerFlowId: string, consumerExecutionId: string, consumerFlowId: string) =>
  ({ kind: 'completion', id, producerExecutionId, producerFlowId, consumerExecutionId, consumerFlowId });
const helper = (id: string, parentFlowId: string, childFlowId: string) => ({ kind: 'subflow', id, parentFlowId, childFlowId });

const map = {
  executions: [['morning', 'writer'], ['evening', 'writer'], ['then', 'reader'], ['by hand', 'printer']].map(([executionId, flowId]) => ({ executionId, flowId })),
  relations: [
    helper('reader helps', 'reader', 'speller'),
    after('1', 'morning', 'writer', 'then', 'reader'),
    after('2', undefined, 'reader', 'by hand', 'printer'),
    after('3', 'by hand', 'printer', 'morning', 'writer'),
    after('4', 'evening', 'writer', 'else', 'other'),
  ],
} as unknown as AutomationMapResponse;

it('follows an automation to everything it starts, also through helpers and in a circle', () => {
  const { flows, relations } = followedFrom(map, 'morning')!;
  expect([...flows].sort()).toEqual(['printer', 'reader', 'speller', 'writer']);
  expect([...relations].sort()).toEqual(['1', '2', '3', 'reader helps']);
});

it('says what follows from an automation another agent starts, and nothing of what came before', () => {
  expect([...followedFrom({ ...map, relations: map.relations.slice(0, 3) }, 'then')!.flows].sort()).toEqual(['printer', 'reader', 'speller']);
  expect(followedFrom(map, 'gone')).toBeUndefined();
});
