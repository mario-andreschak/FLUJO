import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { validateFlow } from '@/utils/shared/flowValidation';
import { evaluateCondition } from '@/utils/shared/edgeConditions';
import type { Flow } from '@/shared/types/flow';
import { agentOf, simpleAgent, step } from '../frontend/agents/testAgent';

const found = (agent: Flow, code: string) => validateFlow(agent, {}).issues.filter(issue => issue.code === code).map(({ nodeId }) => nodeId);
const question = { mode: 'approval', prompt: 'Send it?' };

describe('Steps that cannot be reached and circles without an end', () => {
  it('finds a step of any kind no way leads to', () => {
    const agent = simpleAgent(step('look'));
    const more = { ...agent, nodes: [...agent.nodes, step('lost', 'static'), step('asked', 'human', question), step('web', 'mcp')] };
    expect(found(more, 'unreachable-node')).toEqual(['lost', 'asked']);
  });

  it('finds a step behind a second way nothing decides on', () => {
    const agent = agentOf([step('start', 'start'), step('look', 'static'), step('a'), step('b'), step('end', 'finish')], ['start>look', 'look>a', 'look>b', 'a>end', 'b>end']);
    expect(found(agent, 'unreachable-node')).toEqual(['b']);
  });

  it('says once, at the person, what a line both ways cuts off', () => {
    const agent = simpleAgent(step('draft'), step('ask', 'human', question), step('send'));
    const both = { ...agent, edges: agent.edges.map(edge => edge.id === 'draft>ask' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    expect(found(both, 'unreachable-node')).toEqual([]);
    expect(found(both, 'human-line-both-ways')).toEqual(['ask']);
    expect(found({ ...both, nodes: [...both.nodes, step('lost')] }, 'unreachable-node')).toEqual(['lost']);
    expect(found(agent, 'human-line-both-ways')).toEqual([]);
  });

  it('finds a circle without a way out, once, and not one a person can end', () => {
    const steps = [step('start', 'start'), step('a', 'static'), step('b', 'static'), step('end', 'finish')];
    expect(found(agentOf(steps, ['start>a', 'a>b', 'b>a']), 'circle-without-end')).toHaveLength(1);
    const asked = agentOf([step('start', 'start'), step('a'), step('ask', 'human', question), step('end', 'finish')], ['start>a', 'a>ask', 'ask>end', 'ask/human-no>a']);
    expect(found(asked, 'circle-without-end')).toEqual([]);
    expect(found(asked, 'unreachable-node')).toEqual([]);
  });

  it('calls nothing wrong with an AI that asks helpers and an AI that chooses', () => {
    const agent = agentOf([step('start', 'start'), step('lead'), step('help'), step('end', 'finish')], ['start>lead', 'lead>help', 'lead>end']);
    const both = { ...agent, edges: agent.edges.map(edge => edge.id === 'lead>help' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    expect(validateFlow(both, {}).issues.map(({ code }) => code)).not.toEqual(expect.arrayContaining(['circle-without-end']));
    expect(found(both, 'unreachable-node')).toEqual([]);
  });
});

it('never fits a rule that does not say what it looks for', () => {
  for (const kind of ['contains', 'regex', 'equals'] as const) {
    expect(evaluateCondition({ kind, value: '' }, 'anything')).toBe(false);
    expect(evaluateCondition({ kind, value: '', negate: true }, 'anything')).toBe(false);
  }
});

it('builds a line both ways into the step of a person as a yes that goes on and a no that goes back', () => {
  const { flow } = compileFlowSpec({
    name: 'Mail',
    nodes: [{ key: 'start', type: 'start' }, { key: 'draft', type: 'static', outputTemplate: 'Hi' }, { key: 'ask', type: 'human', human: question }, { key: 'end', type: 'finish' }],
    edges: [{ from: 'start', to: 'draft' }, { from: 'draft', to: 'ask', bidirectional: true }, { from: 'ask', to: 'end' }],
  } as unknown as Parameters<typeof compileFlowSpec>[0], {});
  const labels = new Map(flow!.nodes.map(({ id, data }) => [id, data.type]));
  expect(flow!.edges.map(({ source, target, data }) => [labels.get(source), labels.get(target), data?.humanOutcome, data?.bidirectional ?? false])).toEqual([
    ['start', 'static', undefined, false], ['static', 'human', undefined, false], ['human', 'static', 'rejected', false], ['human', 'finish', undefined, false],
  ]);
});
