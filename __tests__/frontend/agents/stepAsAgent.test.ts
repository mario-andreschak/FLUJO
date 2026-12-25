import { canBeAgent, stepAsAgent } from '@/frontend/components/Agents/steps/stepAsAgent';
import { setBothWays } from '@/frontend/components/Agents/map/mapEdits';
import { addApp, addHelper, appsOf, helpersOf } from '@/frontend/components/Agents/steps/stepEdits';
import { validateFlow } from '@/utils/shared/flowValidation';
import { agentOf, simpleAgent, step, waysOf } from './testAgent';

const base = simpleAgent(step('look', 'process', { promptTemplate: 'Look.', boundModel: 'Claude' }, 'Look'), step('write', 'process', { promptTemplate: 'Write.', boundModel: 'Claude' }, 'Write'));
const agent = addHelper(addApp({ ...base, nodes: base.nodes.map(node => node.id === 'start' ? { ...node, data: { ...node.data, properties: { promptTemplate: 'Be kind.' } } } : node) },
  'write', { server: 'mail', name: 'Mail', tools: ['send'] }), 'write', { id: 'other', name: 'Other', description: '' });

describe('A step that becomes an agent of its own', () => {
  const { made, asker } = stepAsAgent(agent, 'write', 'Writer');

  it('takes its instructions, those for every step, its apps and its helpers along', () => {
    expect(made).toMatchObject({ name: 'Writer' });
    expect(made.id).not.toBe(agent.id);
    expect(made.nodes.find(({ data }) => data.type === 'start')?.data.properties).toMatchObject({ promptTemplate: 'Be kind.' });
    expect(made.nodes.find(({ id }) => id === 'write')?.data.properties).toMatchObject({ boundModel: 'Claude' });
    expect(appsOf(made, 'write').map(({ data }) => data.properties?.enabledTools)).toEqual([['send']]);
    expect(helpersOf(made, 'write').map(({ data }) => data.properties?.subflowId)).toEqual(['other']);
    expect(validateFlow(made).issues.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(validateFlow(asker).issues.filter(({ severity }) => severity === 'error')).toEqual([]);
  });

  it('is asked for its work in the same place, and nothing it used stays behind', () => {
    expect(waysOf(asker)).toEqual(['look>write', 'start>look', 'write>end']);
    expect(asker.nodes.find(({ id }) => id === 'write')?.data).toMatchObject({ type: 'subflow', label: 'Writer', properties: { subflowId: made.id } });
    expect(asker.nodes.filter(({ data }) => data.type === 'mcp' || data.properties?.subflowId === 'other')).toEqual([]);
  });

  it('leaves an app that another step uses too', () => {
    const app = appsOf(agent, 'write')[0];
    const shared = { ...agent, edges: [...agent.edges, { ...agent.edges.find(({ target }) => target === app.id)!, id: 'second', source: 'look' }] };
    const parts = stepAsAgent(shared, 'write', 'Writer');
    expect(appsOf(parts.asker, 'look')).toEqual([app]);
    expect(appsOf(parts.made, 'write')).toHaveLength(1);
  });

  it('is not offered where the work splits up or goes back', () => {
    expect(canBeAgent(agent, 'write')).toBe(true);
    expect(canBeAgent(agent, 'start')).toBe(false);
    const sorting = agentOf([step('start', 'start'), step('sort'), step('a'), step('end', 'finish')], ['start>sort', 'sort>a', 'sort>end', 'a>end']);
    expect(canBeAgent(sorting, 'sort')).toBe(false);
    expect(canBeAgent(setBothWays(agent, 'look>write', true), 'write')).toBe(false);
  });
});
