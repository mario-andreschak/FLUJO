import {
  addConnected, canGoBothWays, connectSteps, hasItsOnlyWay, placeBeside, removeFromMap, setBothWays,
} from '@/frontend/components/Agents/map/mapEdits';
import { agentOf, simpleAgent, step, waysOf } from './testAgent';

const between = (source: string, target: string) => ({ source, target, sourceHandle: 'process-bottom', targetHandle: 'process-top' });

describe('Changing an agent on the map', () => {
  const agent = simpleAgent(step('look'), step('write'));

  it('connects two steps, and not what cannot be connected', () => {
    const lost = { ...agent, nodes: [...agent.nodes, step('new')] };
    expect(waysOf(connectSteps(lost, between('write', 'new'), false))).toContain('write>new');
    expect(connectSteps(agent, { source: 'end', sourceHandle: 'finish-top', target: 'look', targetHandle: 'process-top' }, false)).toBe(agent);
  });

  it('lets a connection go both ways when it is drawn back over', () => {
    const both = connectSteps(agent, between('write', 'look'), false);
    expect(waysOf(both)).toEqual(waysOf(agent));
    expect(both.edges.find(({ id }) => id === 'look>write')).toMatchObject({ data: { bidirectional: true }, markerStart: expect.anything() });
    const again = setBothWays(both, 'look>write', false).edges.find(({ id }) => id === 'look>write');
    expect(again?.data?.bidirectional).toBe(false);
    expect(again?.markerStart).toBeUndefined();
  });

  it('offers both ways only where the agent could go back', () => {
    const find = (id: string) => agent.edges.find(edge => edge.id === id)!;
    expect(canGoBothWays(agent, find('look>write'))).toBe(true);
    expect(canGoBothWays(agent, find('start>look'))).toBe(false);
  });

  it('puts a new step where the connection was dropped', () => {
    const { agent: next, step: added } = addConnected(agent, 'human', { nodeId: 'write', handleId: 'process-bottom' }, { x: 30, y: 900 });
    expect(added).toMatchObject({ position: { x: 30, y: 900 }, data: { type: 'human' } });
    expect(waysOf(next)).toContain(`write>${added.id}`);
  });

  it('places a new step beside the side it was asked from', () => {
    const at = step('one');
    expect(placeBeside(at, 'bottom').y).toBeGreaterThan(placeBeside(at, 'right').y);
    expect(placeBeside(at, 'left').x).toBeLessThan(0);
  });

  it('knows that a helper in the row has only one way on', () => {
    const inRow = agentOf([step('start', 'start'), step('ask', 'subflow'), step('write'), step('end', 'finish')], ['start>ask', 'ask>write', 'write>end']);
    expect(hasItsOnlyWay(inRow, 'ask')).toBe(true);
    expect(hasItsOnlyWay({ ...inRow, edges: inRow.edges.filter(({ id }) => id !== 'ask>write') }, 'ask')).toBe(false);
    expect(hasItsOnlyWay(inRow, 'write')).toBe(false);
  });

  it('removes steps with their connections, but never where the agent begins', () => {
    const left = removeFromMap(agent, ['start', 'look'], []);
    expect(left.nodes.map(({ id }) => id)).toEqual(['start', 'write', 'end']);
    expect(waysOf(left)).toEqual(['write>end']);
    expect(waysOf(removeFromMap(agent, [], ['look>write']))).toEqual(['start>look', 'write>end']);
  });
});
