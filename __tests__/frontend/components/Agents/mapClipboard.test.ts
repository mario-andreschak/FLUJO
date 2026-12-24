import { copySteps, hasCopiedSteps, pasteSteps } from '@/frontend/components/Agents/map/mapClipboard';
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

  it('copies nothing when only the beginning is chosen', () => {
    expect(copySteps(agent, ['start'])).toBe(false);
    expect(hasCopiedSteps()).toBe(false);
    expect(pasteSteps(agent)).toEqual({ agent, ids: [] });
  });
});
