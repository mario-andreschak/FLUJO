import { onlyStepOf, stepList, type ListItem } from '@/frontend/components/Agents/steps/stepTree';
import { agentOf, simpleAgent, step } from './testAgent';

/** The list in short: a name, `(back to x)`, or the ways in brackets. */
const inShort = (items: ListItem[]): unknown => items.map(item => {
  if (item.kind === 'step') return item.step.id;
  if (item.kind === 'jump') return `${item.isBack ? 'back to' : 'on with'} ${item.to.id}`;
  if (item.kind === 'done') return 'done';
  if (item.kind === 'apart') return { apart: inShort(item.items) };
  return item.ways.map(way => [way.answers?.join(), inShort(way.items)]);
});

describe('The steps of an agent as a list', () => {
  it('shows steps that follow each other in the order the agent takes them', () => {
    expect(inShort(stepList(simpleAgent(step('look'), step('check', 'human'), step('write'))))).toEqual(['look', 'check', 'write']);
  });

  it('knows the only step of an agent', () => {
    expect(onlyStepOf(stepList(simpleAgent(step('answer'))))?.id).toBe('answer');
    expect(onlyStepOf(stepList(simpleAgent(step('look'), step('write'))))).toBeUndefined();
  });

  it('groups the ways of a step and goes on below them where they meet again', () => {
    const agent = agentOf(
      [step('start', 'start'), step('sort'), step('short'), step('long'), step('send'), step('end', 'finish')],
      ['start>sort', 'sort>short', 'sort>long', 'short>send', 'long>send', 'send>end'],
    );
    expect(inShort(stepList(agent))).toEqual(['sort', [[undefined, ['short']], [undefined, ['long']]], 'send']);
  });

  it('says which answer of a person leads where, and that a no goes back', () => {
    const agent = agentOf(
      [step('start', 'start'), step('write'), step('ask', 'human'), step('send'), step('end', 'finish')],
      ['start>write', 'write>ask', 'ask>send', 'ask/human-no>write', 'send>end'],
    );
    expect(inShort(stepList(agent))).toEqual(['write', 'ask', [['accepted', ['send']], ['rejected', ['back to write']]]]);
  });

  it('says where the agent is done while other ways go on', () => {
    const agent = agentOf(
      [step('start', 'start'), step('sort'), step('a'), step('b'), step('c'), step('send'), step('end', 'finish')],
      ['start>sort', 'sort>a', 'sort>b', 'sort>c', 'a>send', 'b>send', 'c>end', 'send>end'],
    );
    expect(inShort(stepList(agent))).toEqual(['sort', [[undefined, ['a']], [undefined, ['b']], [undefined, ['c', 'done']]], 'send']);
  });

  it('leaves apps, files and helpers out, because they stand in their step', () => {
    const agent = agentOf(
      [step('start', 'start'), step('look'), step('web', 'mcp'), step('notes', 'resource'), step('end', 'finish')],
      ['start>look', 'look/process-right-mcp>web', 'look/process-right-resource>notes', 'look>end'],
    );
    expect(inShort(stepList(agent))).toEqual(['look']);
  });

  it('shows steps nothing leads to below the others, so nothing is hidden', () => {
    const agent = simpleAgent(step('look'));
    expect(inShort(stepList({ ...agent, nodes: [...agent.nodes, step('lost')] }))).toEqual(['look', { apart: ['lost'] }]);
  });

  it('shows a connection that goes both ways as two ways', () => {
    const agent = simpleAgent(step('look'), step('write'));
    const both = { ...agent, edges: agent.edges.map(edge => edge.id === 'look>write' ? { ...edge, data: { bidirectional: true } } : edge) };
    expect(inShort(stepList(both))).toEqual(['look', 'write', [[undefined, ['back to look']], [undefined, ['done']]]]);
  });

  it('says in words where ways cross, and shows every step once', () => {
    const crossing = agentOf(
      [step('start', 'start'), step('sort'), step('a'), step('b'), step('c'), step('d'), step('end', 'finish')],
      ['start>sort', 'sort>a', 'sort>b', 'a>c', 'a>d', 'b>c', 'b>d', 'c>end', 'd>end'],
    );
    const list = inShort(stepList(crossing));
    expect(JSON.stringify(list)).toContain('on with');
    for (const id of ['sort', 'a', 'b', 'c', 'd']) expect(JSON.stringify(list).split(`"${id}"`)).toHaveLength(2);
  });
});
