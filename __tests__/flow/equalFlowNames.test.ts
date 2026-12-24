import { flowService } from '@/backend/services/flow';
import { flowApiName } from '@/shared/types/flow/apiName';
import type { Flow } from '@/shared/types/flow';
import { ensureWorkspaceDirs, runWithWorkspace } from '@/utils/workspace';
import { saveCollectionItem } from '@/utils/storage/backend';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import { renderCatalog } from '@/backend/services/flow/generationContext';
import { withModelApiNames } from '@/shared/types/model/apiName';
import type { Model } from '@/shared/types/model';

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

it('a restored backup gives each agent back the name programs use, in any order', async () => {
  await runWithWorkspace('restore', async () => {
    await ensureWorkspaceDirs();
    await flowService.saveFlow(flow('z-first', 'Research'));
    await flowService.saveFlow(flow('a-second', 'Research'));
    const before = await names();
    expect(before).toEqual({ 'z-first': ['Research', 'Research'], 'a-second': ['Research', 'Research-2'] });
    const backup = await flowService.loadFlowsForBackup();
    for (const order of [backup, [...backup].reverse()]) {
      for (const id of Object.keys(before)) await flowService.deleteFlow(id);
      expect((await flowService.restoreFlows(structuredClone(order))).every(result => result.success)).toBe(true);
      expect(await names()).toEqual(before);
    }
  });
});

it('agents that had equal names before keep a name another one already had, and keep theirs after a delete', async () => {
  await runWithWorkspace('older', async () => {
    await ensureWorkspaceDirs();
    for (const [id, name] of [['a', 'Research'], ['b', 'Research'], ['c', 'Research-2']]) await saveCollectionItem('flows', id, flow(id, name));
    expect(flowApiName((await flowService.getFlow('b'))!)).toBe('Research-3');
    expect(await names()).toEqual({ a: ['Research', 'Research'], b: ['Research', 'Research-3'], c: ['Research-2', 'Research-2'] });
    await flowService.deleteFlow('a');
    global.__flujo_flowsCacheByWorkspace?.clear();
    expect(await names()).toEqual({ b: ['Research', 'Research-3'], c: ['Research-2', 'Research-2'] });
  });
});

it('AI models keep their names for programs the same way', () => {
  const models = [['a', 'Lead'], ['b', 'lead'], ['c', 'Lead-2']].map(([id, displayName]) => ({ id, name: 'x', displayName, ApiKey: '' }) as Model);
  expect(withModelApiNames(models).map(model => model.apiName)).toEqual([undefined, 'lead-3', undefined]);
});

it('FLUJO\'s own tools ask which of several equal agents is meant, and know the name programs use', async () => {
  await runWithWorkspace('tools', async () => {
    await ensureWorkspaceDirs();
    for (const id of ['one', 'two']) await flowService.saveFlow(flow(id, 'Research'));
    const call = async (tool: string, args: Record<string, unknown>) =>
      JSON.stringify(await internalCallTool({} as Parameters<typeof internalCallTool>[0], tool, args));

    const asked = await call('delete_flow', { flow: 'research' });
    expect(asked).toMatch(/2 have the name.*id one.*Research-2.*id two/);
    expect(Object.keys(await names())).toEqual(['one', 'two']);
    expect(await call('read_flow', { flow: 'Research-2' })).toMatch(/two/);

    const flows = (await flowService.loadFlows()).map(item => ({ id: item.id, name: item.name, apiName: item.apiName, nodeCount: 0 }));
    expect(renderCatalog({ models: [], servers: [], flows })).toMatch(/"Research" \(id: one\)[^]*"Research" \(id: two, for programs "Research-2"\)/);

    await call('delete_flow', { flow: 'Research-2' });
    expect(Object.keys(await names())).toEqual(['one']);
  });
});
