import {
  addApp, addHelper, addStep, appsOf, changeStep, copyStep, detach, helpersOf, makeStep, moveStep, neighbourOf, ownerOf, removeSteps, renameStep, withAi, withToolsOfApp, withValues,
} from '@/frontend/components/Agents/steps/stepEdits';
import { ownWaysOf, withWordsOfWay } from '@/frontend/components/Agents/steps/instructions';
import type { Flow } from '@/shared/types/flow';
import { ai } from './agentsPage';
import { agentOf, simpleAgent, step, waysOf } from './testAgent';

const web = { server: 'web', name: 'Web search', tools: ['search'] };

const promptOf = (agent: Flow, id: string) => String(agent.nodes.find(node => node.id === id)?.data.properties?.promptTemplate);
const withRules = (agent: Flow, rules: Record<string, object>): Flow =>
  ({ ...agent, edges: agent.edges.map(edge => rules[edge.id] ? { ...edge, data: { ...edge.data, ...rules[edge.id] } } : edge) });

describe('Changing the steps of an agent', () => {
  it('adds a step at the end, before the agent is done', () => {
    const agent = addStep(simpleAgent(step('look')), step('new'));
    expect(waysOf(agent)).toEqual(['look>new', 'new>end', 'start>look']);
    const placeOf = (id: string) => agent.nodes.find(node => node.id === id)!.position.y;
    expect([placeOf('look'), placeOf('new'), placeOf('end')]).toEqual([180, 360, 540]);
  });

  it('adds a step between two others', () => {
    expect(waysOf(addStep(simpleAgent(step('look'), step('write')), step('new'), { after: 'look' }))).toEqual(['look>new', 'new>write', 'start>look', 'write>end']);
  });

  it('keeps the rule of a way when a step is put into it', () => {
    const agent = agentOf([step('start', 'start'), step('sort'), step('a'), step('b'), step('end', 'finish')], ['start>sort', 'sort>a', 'sort>b', 'a>end', 'b>end']);
    const rule = { kind: 'contains', value: 'urgent' };
    const withRule = { ...agent, edges: agent.edges.map(edge => edge.id === 'sort>a' ? { ...edge, data: { ...edge.data, condition: rule } } : edge) };
    const changed = addStep(withRule, step('new'), { after: 'sort', way: 'sort>a' });
    expect(waysOf(changed)).toEqual(['a>end', 'b>end', 'new>a', 'sort>b', 'sort>new', 'start>sort']);
    expect(changed.edges.find(edge => edge.source === 'sort' && edge.target === 'new')?.data?.condition).toEqual(rule);
  });

  it('gives an agent without an end one when its first step is added', () => {
    const agent = addStep(agentOf([step('start', 'start')], []), step('new'));
    expect(agent.nodes.map(node => node.data.type)).toEqual(['start', 'process', 'finish']);
    expect(agent.edges).toHaveLength(2);
  });

  it('closes the gap when a step is removed, and takes along what only this step used', () => {
    const agent = addApp(addApp(simpleAgent(step('look'), step('write')), 'look', web), 'write', { ...web, server: 'files' });
    const left = removeSteps(agent, ['look']);
    expect(waysOf(left).filter(way => !way.startsWith('write>') || way === 'write>end')).toEqual(['start>write', 'write>end']);
    expect(left.nodes.filter(node => node.data.type === 'mcp').map(node => node.data.properties?.boundServer)).toEqual(['files']);
  });

  it('lets the AI before a removed step choose among the ways that step had', () => {
    const sorting = agentOf([step('start', 'start'), step('look'), step('sort'), step('a'), step('b'), step('end', 'finish')], ['start>look', 'look>sort', 'sort>a', 'sort>b', 'a>end', 'b>end']);
    const rule = { kind: 'contains', value: 'urgent' };
    const withRule = { ...sorting, edges: sorting.edges.map(edge => edge.id === 'sort>a' ? { ...edge, data: { ...edge.data, condition: rule } } : edge) };
    const left = removeSteps(withRule, ['sort']);
    expect(waysOf(left)).toEqual(['a>end', 'b>end', 'look>a', 'look>b', 'start>look']);
    expect(left.edges.find(({ source, target }) => source === 'look' && target === 'a')?.data?.condition).toEqual(rule);
    expect(waysOf(removeSteps(removeSteps(withRule, ['look']), ['sort']))).toEqual(['a>end', 'b>end', 'start>a']);
  });

  it('keeps an app another step still uses', () => {
    const agent = addApp(simpleAgent(step('look'), step('write')), 'look', web);
    const app = appsOf(agent, 'look')[0];
    const shared = { ...agent, edges: [...agent.edges, { ...agent.edges.at(-1)!, id: 'second', source: 'write', target: app.id }] };
    expect(appsOf(removeSteps(shared, ['look']), 'write')).toEqual([app]);
    expect(appsOf(detach(shared, 'look', app.id), 'write')).toEqual([app]);
    expect(detach(agent, 'look', app.id).nodes).not.toContain(app);
  });

  it('changes the place of two steps, and only of steps in a row', () => {
    const agent = simpleAgent(step('look'), step('write'));
    expect(neighbourOf(agent, 'look', -1)).toBeUndefined();
    const moved = moveStep(agent, 'look', 1);
    expect(waysOf(moved)).toEqual(['look>end', 'start>write', 'write>look']);
    expect(waysOf(moveStep(moved, 'look', -1))).toEqual(waysOf(agent));
  });

  it('takes the rule of a step along when it changes its place, without the bends of the old line', () => {
    const [yes, urgent] = ['yes', 'urgent'].map(value => ({ condition: { kind: 'contains', value } }));
    const agent = withRules(simpleAgent(step('look'), step('write')), { 'look>write': { ...urgent, waypoints: [{ x: 1, y: 1 }] }, 'write>end': yes });
    const ruleOf = (flow: Flow, source: string) => flow.edges.find(edge => edge.source === source)?.data;
    const moved = moveStep(agent, 'look', 1);
    expect(waysOf(moved)).toEqual(['look>end', 'start>write', 'write>look']);
    expect(ruleOf(moved, 'write')).toEqual({ edgeType: 'standard', ...yes });
    expect(ruleOf(moved, 'look')).toEqual({ edgeType: 'standard', ...urgent });
    expect(ruleOf(moved, 'start')).toEqual({ edgeType: 'standard' });
  });

  it('keeps that two steps lead to each other when they change their places', () => {
    const agent = withRules(simpleAgent(step('look'), step('write')), { 'look>write': { bidirectional: true } });
    const both = moveStep(agent, 'look', 1).edges.filter(edge => edge.data?.bidirectional);
    expect(waysOf({ edges: both })).toEqual(['write>look']);
  });

  it('makes a second step with apps of its own', () => {
    const agent = addApp(simpleAgent(step('look')), 'look', web);
    const { agent: next, copy } = copyStep(agent, 'look');
    expect(next.edges.filter(({ source, target }) => source === 'look' && target === copy!.id)).toHaveLength(1);
    const [own] = appsOf(next, copy!.id);
    expect(own.data.properties?.boundServer).toBe('web');
    expect(own.id).not.toBe(appsOf(next, 'look')[0].id);
  });

  it('gives a second step also the app that another step uses with it', () => {
    const agent = addApp(simpleAgent(step('look'), step('write')), 'look', web);
    const [app] = appsOf(agent, 'look');
    const shared = { ...agent, edges: [...agent.edges, { ...agent.edges.at(-1)!, id: 'second', source: 'write', target: app.id }] };
    const { agent: next, copy } = copyStep(shared, 'look');
    expect(appsOf(next, copy!.id)).toEqual([app]);
  });

  it('writes into a copy only where the copy itself can go', () => {
    const sorting = agentOf([step('start', 'start'), step('sort', 'process', { promptTemplate: 'Sort.' }), step('a'), step('person', 'human'), step('end', 'finish')], ['start>sort', 'sort>a', 'sort>person', 'a>end', 'person>end']);
    const told = addHelper(withWordsOfWay(sorting, 'sort', 'a', 'If it is urgent'), 'sort', { id: 'other', name: 'Other', description: '' });
    expect(promptOf(told, 'sort')).toContain('handoff_to_a}');
    const { agent, copy } = copyStep(told, 'sort');
    expect(promptOf(agent, copy!.id)).not.toMatch(/handoff_to_(a|person)}/);
    expect(promptOf(agent, copy!.id)).toContain('handoff_to_other}');
    expect(promptOf(agent, 'sort')).toBe(promptOf(told, 'sort'));
  });

  it('keeps the own rule for the way a copy in a row goes on', () => {
    const agent = withWordsOfWay(simpleAgent(step('look', 'process', { promptTemplate: 'Look.' })), 'look', 'end', 'Once everything is found');
    const { agent: next, copy } = copyStep(agent, 'look');
    expect(ownWaysOf(next, copy!).map(({ to, words }) => [to.id, words])).toEqual([['end', 'Once everything is found']]);
  });

  it('leaves out what was chosen for the AI before when a step gets another AI', () => {
    const { data } = step('look', 'process', { boundModel: 'Claude', maxTurns: 5, reasoningEffort: 'high', thinkingLevel: 'high', serviceTier: 'priority', temperature: 1.5 });
    expect(withAi(data, ai('GPT')).properties).toEqual({ boundModel: 'GPT', modelName: 'GPT-technical', maxTurns: 5 });
  });

  it('gives a step an app once, and notes its tools when it says which ones it has', () => {
    const silent = addApp(simpleAgent(step('look')), 'look', { server: 'web', name: 'Web search' });
    expect(addApp(silent, 'look', web)).toBe(silent);
    const toolsIn = (agent: typeof silent) => appsOf(agent, 'look')[0].data.properties;
    expect(toolsIn(silent)).not.toHaveProperty('enabledTools');
    const known = withToolsOfApp(silent, 'web', ['search']);
    expect(toolsIn(known)?.enabledTools).toEqual(['search']);
    expect(toolsIn(withToolsOfApp(known, 'web', ['search', 'new']))?.enabledTools).toEqual(['search']);
  });

  it('gives a step a helper once, never the agent itself', () => {
    const agent = simpleAgent(step('look'));
    const helped = addHelper(agent, 'look', { id: 'other', name: 'Other', description: '' });
    expect(helpersOf(helped, 'look').map(node => node.data.properties?.subflowId)).toEqual(['other']);
    expect(ownerOf(helped, helpersOf(helped, 'look')[0].id)?.id).toBe('look');
    expect(addHelper(helped, 'look', { id: 'other', name: 'Other', description: '' })).toBe(helped);
    expect(addHelper(agent, 'look', { id: 'agent', name: 'Itself', description: '' })).toBe(agent);
  });

  it('connects the apps the tools of a fixed step need', () => {
    const agent = simpleAgent(step('fixed', 'static', { entries: [] }));
    const entries = [{ kind: 'toolCall', serverName: 'files', toolName: 'read', argumentsJson: '{}', result: '', executionMode: 'real' }];
    expect(appsOf(changeStep(agent, 'fixed', data => withValues(data, { entries })), 'fixed').map(node => node.data.properties?.boundServer)).toEqual(['files']);
  });

  it('keeps the old name when a name is emptied, and remembers a name the person gave', () => {
    const { data } = makeStep('process');
    expect(renameStep(data, '  ')).toBe(data);
    expect(renameStep(data, 'Look')).toMatchObject({ label: 'Look', properties: { nameIsCustom: true } });
  });

  it('does not store what FLUJO does anyway', () => {
    expect(withValues({ label: '', type: 'process', properties: { a: 1, b: 2 } }, { a: undefined, b: 3 }).properties).toEqual({ b: 3 });
  });
});
