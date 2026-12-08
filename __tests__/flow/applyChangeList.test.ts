import type { Edge, Node } from '@xyflow/react';
import {
  applyEdgeChangeList,
  applyNodeChangeList,
} from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/applyChangeList';

const edge = (id: string, label: string): Edge => ({ id, source: 'a', target: 'b', label });
const node = (id: string, selected = false): Node => ({ id, position: { x: 0, y: 0 }, data: {}, selected });

describe('applying the builder change lists with xyflow 13 changesets', () => {
  it('keeps a redrawn connection that reuses the id of the one it replaces', () => {
    const before = [edge('a:out->b:in', 'old'), edge('other', 'kept')];
    const after = applyEdgeChangeList([
      { type: 'remove', id: 'a:out->b:in' },
      { type: 'add', id: 'a:out->b:in', item: edge('a:out->b:in', 'new') },
    ], before);
    expect(after.map(e => [e.id, e.label])).toEqual([['other', 'kept'], ['a:out->b:in', 'new']]);
  });

  it('removes replaced connections with other ids and adds the new one', () => {
    const after = applyEdgeChangeList([
      { type: 'remove', id: 'old' },
      { type: 'add', id: 'new', item: edge('new', 'new') },
    ], [edge('old', 'old')]);
    expect(after.map(e => e.id)).toEqual(['new']);
  });

  it('deselects the current nodes and adds the new one selected', () => {
    const after = applyNodeChangeList([
      { type: 'select', id: 'a', selected: false },
      { type: 'add', id: 'b', item: node('b', true) },
    ], [node('a', true)]);
    expect(after.map(n => [n.id, n.selected])).toEqual([['a', false], ['b', true]]);
  });
});
