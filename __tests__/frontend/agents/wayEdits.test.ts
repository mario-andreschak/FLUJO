import { addConnected, connectSteps } from '@/frontend/components/Agents/map/mapEdits';
import { addStep, moveStep, removeSteps } from '@/frontend/components/Agents/steps/stepEdits';
import { answersOf } from '@/frontend/components/Agents/steps/stepTree';
import { addWay, afterAnswerOf, goalsFrom, moveWay, separateLines, setAfterAnswer } from '@/frontend/components/Agents/steps/wayEdits';
import type { Flow } from '@/shared/types/flow';
import { agentOf, simpleAgent, step, waysOf } from './testAgent';

const agent = simpleAgent(step('draft'), step('ask', 'human'), step('send'));
const askOf = (current: Flow) => current.nodes.find(({ id }) => id === 'ask')!;
const inShort = (current: Flow) => answersOf(current, askOf(current)).map(({ answer, to }) => `${answer}: ${to?.id ?? 'stops'}`);

describe('What the agent does after an answer', () => {
  it('leads each answer to one place', () => {
    const back = setAfterAnswer(agent, 'ask', 'rejected', { step: 'draft' });
    expect(inShort(back)).toEqual(['accepted: send', 'rejected: draft']);
    expect(waysOf(back).filter(way => way.startsWith('ask>'))).toEqual(['ask>draft', 'ask>send']);
    const elsewhere = setAfterAnswer(back, 'ask', 'rejected', { step: 'send' });
    expect(inShort(elsewhere)).toEqual(['accepted: send', 'rejected: send']);
    expect(inShort(setAfterAnswer(elsewhere, 'ask', 'rejected', 'stop'))).toEqual(['accepted: send', 'rejected: stops']);
  });

  it('goes on anyway without a line of its own', () => {
    const onward = setAfterAnswer(agent, 'ask', 'rejected', 'goOn');
    expect(inShort(onward)).toEqual(['accepted: send', 'rejected: send']);
    expect(afterAnswerOf(onward, askOf(onward), 'rejected')).toEqual({ does: 'goOn' });
    expect(afterAnswerOf(agent, askOf(agent), 'rejected')).toEqual({ does: 'stop' });
  });

  it('says of a line both ways what really happens after a yes, until it is repaired', () => {
    const both = { ...agent, edges: agent.edges.map(edge => edge.id === 'draft>ask' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    expect(inShort(both)).toEqual(['accepted: draft', 'rejected: stops']);
    expect(afterAnswerOf(both, askOf(both), 'accepted').goesTo).toBe('draft');
    expect(afterAnswerOf(both, askOf(both), 'rejected')).toEqual({ does: 'stop' });
    const repaired = separateLines(both, 'ask');
    expect(afterAnswerOf(repaired, askOf(repaired), 'accepted').goesTo).toBe('send');
    expect(afterAnswerOf(repaired, askOf(repaired), 'rejected').goesTo).toBe('draft');
  });

  it('keeps the way of a no while steps are added, moved and taken out', () => {
    const back = setAfterAnswer(agent, 'ask', 'rejected', { step: 'draft' });
    const longer = addStep(back, step('log'), { after: 'ask' });
    expect(inShort(longer)).toEqual(['accepted: log', 'rejected: draft']);
    expect(inShort(removeSteps(longer, ['log']))).toEqual(['accepted: send', 'rejected: draft']);
    const added = addStep(back, step('last'));
    expect(waysOf(added)).toContain('send>last');
  });

  it('never makes a line for both directions into the step of a person', () => {
    const twoWays = agentOf([step('start', 'start'), step('a'), step('b'), step('ask', 'human'), step('end', 'finish')], ['start>a', 'a>b', 'b>ask', 'ask>end']);
    const both = { ...twoWays, edges: twoWays.edges.map(edge => edge.id === 'a>b' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    for (const next of [removeSteps(both, ['b']), moveStep(both, 'b', 1), addStep(both, step('new', 'human'), { after: 'a' })]) {
      const people = next.nodes.filter(({ data }) => data.type === 'human').map(({ id }) => id);
      expect(next.edges.filter(edge => people.includes(edge.target) && edge.data?.bidirectional)).toEqual([]);
    }
  });

  it('knows the answer a line is for by the dot it was drawn to', () => {
    const toNo = connectSteps(agent, { source: 'draft', sourceHandle: 'process-bottom', target: 'ask', targetHandle: 'human-no' }, false);
    expect(inShort(toNo)).toEqual(['accepted: send', 'rejected: draft']);
  });
});

describe('Another way out of a step', () => {
  it('lets an AI decide and gives any other step a rule to fill in', () => {
    expect(addWay(agent, 'send', { step: 'draft' }).edge?.data?.condition).toBeUndefined();
    const fixed = simpleAgent(step('look', 'static'), step('write'), step('send'));
    const { agent: next, edge } = addWay(fixed, 'look', { step: 'send' });
    expect(edge?.data?.condition).toEqual({ kind: 'contains', value: '' });
    expect(waysOf(next)).toContain('look>write');
  });

  it('leads to a new step that goes on to the end, or somewhere else later', () => {
    const { agent: next, edge } = addWay(agent, 'draft', { added: step('refuse', 'static') });
    expect(waysOf(next)).toEqual(expect.arrayContaining(['draft>ask', 'draft>refuse', 'refuse>end']));
    const moved = moveWay(next, edge!.id, { step: 'send' });
    expect(waysOf(moved.agent)).toContain('draft>send');
    expect(waysOf(moved.agent)).not.toContain('draft>refuse');
  });

  it('knows which steps the agent has been at before', () => {
    expect(goalsFrom(agent, 'ask').map(({ step: { id }, isBack }) => [id, isBack])).toEqual([['draft', true], ['send', false]]);
  });

  it('calls no step "back" that comes later, however the agent goes round', () => {
    const inShort = (current: Flow, id: string) => goalsFrom(current, id).map(({ step: to, isBack }) => `${isBack ? 'back to' : 'on with'} ${to.id}`);
    const long = setAfterAnswer(simpleAgent(step('collect'), step('sort'), step('write'), step('ask', 'human')), 'ask', 'rejected', { step: 'collect' });
    expect(inShort(long, 'collect')).toEqual(['on with sort', 'on with write', 'on with ask']);
    expect(inShort(long, 'sort')).toEqual(['back to collect', 'on with write', 'on with ask']);
    expect(inShort(long, 'ask')).toEqual(['back to collect', 'back to sort', 'back to write']);

    const later = addWay(setAfterAnswer(agent, 'ask', 'rejected', { step: 'draft' }), 'send', { step: 'draft' }).agent;
    expect(inShort(later, 'draft')).toEqual(['on with ask', 'on with send']);
    expect(inShort(later, 'ask')).toEqual(['back to draft', 'on with send']);
    expect(inShort(later, 'send')).toEqual(['back to draft', 'back to ask']);
  });

  it('puts a step drawn from a step with one way in between, so that none is lost', () => {
    const fixed = simpleAgent(step('look', 'static'), step('write'));
    const { agent: next, step: added } = addConnected(fixed, 'process', { nodeId: 'look', handleId: 'static-bottom' }, { x: 0, y: 0 });
    expect(waysOf(next)).toEqual(expect.arrayContaining([`look>${added.id}`, `${added.id}>write`]));
    expect(waysOf(next)).not.toContain('look>write');
  });
});
