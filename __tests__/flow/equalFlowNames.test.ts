import { flowService } from '@/backend/services/flow';
import { flowApiName } from '@/shared/types/flow/apiName';
import type { Flow } from '@/shared/types/flow';
import { ensureWorkspaceDirs } from '@/utils/workspace';

const flow = (id: string, name: string): Flow => ({ id, name, nodes: [], edges: [] });
const names = async () => Object.fromEntries((await flowService.loadFlows()).map(item => [item.id, [item.name, flowApiName(item)]]));

beforeAll(() => ensureWorkspaceDirs());

it('agents may have the same name; other programs reach each one under a name of its own that stays', async () => {
  for (const id of ['one', 'two', 'three']) expect(await flowService.saveFlow(flow(id, 'Research'))).toMatchObject({ success: true });
  expect(await names()).toEqual({ one: ['Research', 'Research'], two: ['Research', 'Research-2'], three: ['Research', 'Research-3'] });

  await flowService.saveFlow(flow('one', 'Reports'));
  await flowService.saveFlow({ ...flow('three', 'Research'), description: 'Changed' });
  await flowService.saveFlow(flow('four', 'Research'));
  expect(await names()).toEqual({
    one: ['Reports', 'Reports'], two: ['Research', 'Research-2'], three: ['Research', 'Research-3'], four: ['Research', 'Research'],
  });
  expect((await flowService.getFlowByName('Research-3'))?.id).toBe('three');
  expect((await flowService.getFlowByName('Research'))?.id).toBe('four');

  await flowService.saveFlow(flow('two', 'Reports'));
  expect((await names()).two).toEqual(['Reports', 'Reports-2']);
});
