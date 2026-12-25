import { copySteps, hasCopiedSteps, pasteSteps } from '@/frontend/components/Agents/map/mapClipboard';
import { withWordsOfWay } from '@/frontend/components/Agents/steps/instructions';
import { simpleAgent, step } from '@/../__tests__/frontend/agents/testAgent';

const agent = simpleAgent(step('look'), step('write'));

beforeEach(() => localStorage.clear());

describe('Copying steps on the map', () => {
  it('puts copied steps with their connections into another agent', () => {
    expect(copySteps(agent, ['look', 'write'])).toBe(true);
    const other = simpleAgent(step('other'));
    const { agent: next, ids } = pasteSteps(other);
    expect(ids).toHaveLength(2);
    expect(next.nodes).toHaveLength(other.nodes.length + 2);
    expect(next.edges.filter(edge => ids.includes(edge.source) && ids.includes(edge.target))).toHaveLength(1);
    expect(next.nodes.some(({ id }) => id === 'look')).toBe(false);
  });

  it('writes into the copies only where they can go themselves', () => {
    const told = [['look', 'write'], ['write', 'end']].reduce((current, [from, to]) => withWordsOfWay(current, from, to, 'Once it is done'),
      simpleAgent(step('look', 'process', { promptTemplate: 'Look.' }), step('write', 'process', { promptTemplate: 'Write.' })));
    const promptsAfter = (ids: string[]) => {
      copySteps(told, ids);
      const { agent: next, ids: pasted } = pasteSteps(told);
      return pasted.map(id => next.nodes.find(node => node.id === id)?.data.properties?.promptTemplate);
    };
    expect(promptsAfter(['look'])).toEqual(['Look.']);
    expect(promptsAfter(['look', 'write'])).toEqual([expect.stringMatching(/^Look\.[^]*Once it is done, hand off to .*handoff_to_write}\.$/), 'Write.']);
  });

  it('copies nothing when only the beginning is chosen', () => {
    expect(copySteps(agent, ['start'])).toBe(false);
    expect(hasCopiedSteps()).toBe(false);
    expect(pasteSteps(agent)).toEqual({ agent, ids: [] });
  });
});
