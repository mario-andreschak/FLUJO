import { onlyStepOf, stepList, type ListItem } from '@/frontend/components/Agents/steps/stepTree';
import { agentOf, simpleAgent, step } from './testAgent';

/** The list in short: a name, `(back to x)`, or the ways in brackets. */
const inShort = (items: ListItem[] | null): unknown => items?.map(item => {
  if (item.kind === 'step') return item.step.id;
  if (item.kind === 'back') return `back to ${item.to.id}`;
  if (item.kind === 'done') return 'done';
  return item.ways.map(way => [way.answer, inShort(way.items)]);
}) ?? null;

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

  it('is no list when a step has nothing that leads to it, so nothing is hidden', () => {
    const agent = simpleAgent(step('look'));
    expect(stepList({ ...agent, nodes: [...agent.nodes, step('lost')] })).toBeNull();
  });

  it('is no list when a connection goes both ways or the ways cross', () => {
    const agent = simpleAgent(step('look'), step('write'));
    expect(stepList({ ...agent, edges: agent.edges.map(edge => edge.id === 'look>write' ? { ...edge, data: { bidirectional: true } } : edge) })).toBeNull();
    const crossing = agentOf(
      [step('start', 'start'), step('sort'), step('a'), step('b'), step('c'), step('d'), step('end', 'finish')],
      ['start>sort', 'sort>a', 'sort>b', 'a>c', 'a>d', 'b>c', 'b>d', 'c>end', 'd>end'],
    );
    expect(stepList(crossing)).toBeNull();
  });
});
