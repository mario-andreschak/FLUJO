import * as fc from 'fast-check';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { flowDifference } from '@/shared/utils/flowDifference';
import { placesThatDiffer, valueAt, withValueAt } from '@/shared/utils/flowPlaces';
import { isSame, mergeFlows, withoutSameSteps } from '@/shared/utils/mergeFlows';
import { mergeTexts } from '@/shared/utils/mergeTexts';

const step = (id: string, properties: Record<string, unknown> = {}, label = id): FlowNode =>
  ({ id, type: 'process', position: { x: 0, y: 0 }, data: { label, type: 'process', properties } });
const edge = (source: string, target: string) =>
  ({ id: `${source}-${target}`, source, target, sourceHandle: 'process-bottom', targetHandle: 'process-top' });
const agent = (nodes: FlowNode[], edges = [] as Flow['edges'], rest: Partial<Flow> = {}): Flow =>
  ({ id: 'a', name: 'Agent', nodes, edges, ...rest });

describe('two people change the same agent', () => {
  const base = agent([step('one', { promptTemplate: 'read', boundModel: 'm1' }), step('two')], [edge('one', 'two')]);

  it('keeps changes to different steps and to different fields of one step', () => {
    const mine = agent([step('one', { promptTemplate: 'read twice', boundModel: 'm1' }), step('two')], base.edges);
    const theirs = agent([step('one', { promptTemplate: 'read', boundModel: 'm2' }), step('two', {}, 'Write')], base.edges, { name: 'Better' });
    const { flow, replaced } = mergeFlows(base, mine, theirs);
    expect(flow.name).toBe('Better');
    expect(flow.nodes[0].data.properties).toEqual({ promptTemplate: 'read twice', boundModel: 'm2' });
    expect(flow.nodes[1].data.label).toBe('Write');
    expect(replaced).toEqual([]);
  });

  it('takes the change that comes last when both wrote into the same field, and says so', () => {
    const mine = agent([step('one', { promptTemplate: 'mine', boundModel: 'm1' }), step('two')], base.edges);
    const theirs = agent([step('one', { promptTemplate: 'theirs', boundModel: 'm1' }), step('two')], base.edges);
    const { flow, replaced } = mergeFlows(base, mine, theirs);
    expect(flow.nodes[0].data.properties?.promptTemplate).toBe('mine');
    expect(replaced).toEqual([['nodes', 'one', 'data', 'properties', 'promptTemplate']]);
  });

  it('puts a text together that they changed at different ends', () => {
    const [start, mine, theirs] = ['Look it up. Then write. Be short.', 'Look it up well. Then write. Be short.', 'Look it up. Then write. Be short. Add links.']
      .map(promptTemplate => agent([step('one', { promptTemplate })]));
    const { flow, replaced } = mergeFlows(start, mine, theirs);
    expect(flow.nodes[0].data.properties?.promptTemplate).toBe('Look it up well. Then write. Be short. Add links.');
    expect(replaced).toEqual([]);
  });

  it('removes a field one of them removed', () => {
    const mine = agent([step('one', { promptTemplate: 'read' }), step('two')], base.edges);
    expect(mergeFlows(base, mine, base).flow.nodes[0].data.properties).toEqual({ promptTemplate: 'read' });
  });

  it('keeps steps both added, and the connections of a step that is gone go with it', () => {
    const mine = agent([...base.nodes, step('mine')], [...base.edges, edge('two', 'mine')]);
    const theirs = agent([step('one', base.nodes[0].data.properties), step('theirs')], [edge('one', 'theirs')]);
    const { flow } = mergeFlows(base, mine, theirs);
    expect(flow.nodes.map(({ id }) => id)).toEqual(['one', 'theirs', 'mine']);
    expect(flow.edges.map(({ id }) => id)).toEqual(['one-theirs']);
  });

  it('brings a step back with its connections when it was deleted while I changed it', () => {
    const mine = agent([base.nodes[0], step('two', { promptTemplate: 'write' })], base.edges);
    const theirs = agent([base.nodes[0]], []);
    const { flow, replaced } = mergeFlows(base, mine, theirs);
    expect(flow.nodes.map(({ id }) => id)).toEqual(['one', 'two']);
    expect(flow.edges.map(({ id }) => id)).toEqual(['one-two']);
    expect(replaced).toEqual([['nodes', 'two']]);
  });

  const agents = fc.array(fc.record({ id: fc.constantFrom('a', 'b', 'c', 'd'), text: fc.constantFrom('x', 'y', 'z') }), { maxLength: 4 })
    .map(items => agent([...new Map(items.map(item => [item.id, step(item.id, { text: item.text })])).values()]));

  it('puts what an undo brings back where it stood', () => {
    const whole = agent([step('one'), step('two'), step('three')], [edge('one', 'two'), edge('two', 'three'), edge('one', 'three')]);
    const without = agent([step('one'), step('three')], [edge('one', 'three')]);
    const undo = withoutSameSteps(without, whole);
    expect(mergeFlows(undo.base, undo.mine, without).flow).toEqual(whole);
    const theirs = agent([...without.nodes, step('theirs')], without.edges);
    expect(mergeFlows(undo.base, undo.mine, theirs).flow.nodes.map(({ id }) => id)).toEqual(['one', 'two', 'three', 'theirs']);
  });

  it('is my agent when nobody else changed anything, and theirs when I did not', () => {
    fc.assert(fc.property(agents, agents, (before, after) => {
      const sorted = ({ nodes }: Flow) => nodes.toSorted((left, right) => left.id.localeCompare(right.id));
      expect(sorted(mergeFlows(before, after, before).flow)).toEqual(sorted(after));
      expect(mergeFlows(before, before, after).flow).toEqual(after);
      expect(mergeFlows(before, after, before).replaced).toEqual([]);
    }));
  });

  it('comes to the same without the steps I left as they are', () => {
    const connected = fc.tuple(agents, fc.array(fc.tuple(fc.constantFrom('a', 'b', 'c', 'd'), fc.constantFrom('a', 'b', 'c', 'd')), { maxLength: 3 }))
      .map(([flow, ways]) => ({ ...flow, edges: [...new Map(ways.map(([from, to]) => [`${from}-${to}`, edge(from, to)])).values()] }));
    fc.assert(fc.property(connected, connected, connected, (before, mine, theirs) => {
      const short = withoutSameSteps(before, mine);
      expect(mergeFlows(short.base, short.mine, theirs)).toEqual(mergeFlows(before, mine, theirs));
    }));
  });

  it('has every step I changed, whatever they did', () => {
    fc.assert(fc.property(agents, agents, agents, (before, mine, theirs) => {
      const { flow } = mergeFlows(before, mine, theirs);
      const old = new Map(before.nodes.map(node => [node.id, node]));
      const changed = mine.nodes.filter(node => old.get(node.id)?.data.properties?.text !== node.data.properties?.text);
      changed.forEach(node => expect(flow.nodes).toContainEqual(node));
    }));
  });
});

describe('what a version changed', () => {
  it('names the steps, and leaves out where they stand', () => {
    const before = agent([step('one'), step('two'), step('three')], [edge('one', 'two')]);
    const after = agent([
      { ...step('one'), position: { x: 90, y: 90 } }, step('two', { promptTemplate: 'x' }, 'Write'), step('four', {}, 'Check'),
    ], [edge('two', 'one')], { name: 'New name' });
    expect(flowDifference(before, after)).toEqual({
      added: ['Check'], removed: ['three'], changed: [{ step: 'Write', values: ['label', 'properties.promptTemplate'] }], renamed: true, ways: [{ what: 'added', from: 'Write', to: 'one' }, { what: 'removed', from: 'one', to: 'Write' }], reordered: false,
    });
    expect(flowDifference(before, { ...before, nodes: before.nodes.map(node => ({ ...node, position: { x: 1, y: 2 } })) }))
      .toEqual({ added: [], removed: [], changed: [], renamed: false, ways: [], reordered: false });
  });

  it('says of the ways only what a person changed', () => {
    const line = agent([step('a'), step('b'), step('c')], [edge('a', 'b'), edge('b', 'c')]);
    const ways = (after: Flow, before = line) => { const { ways: found, reordered } = flowDifference(before, after); return { ways: found, reordered }; };
    const back = { ...edge('c', 'a'), sourceHandle: 'human-rejected', data: { humanOutcome: 'rejected' } };
    expect(ways({ ...line, edges: [...line.edges, back] })).toEqual({ ways: [{ what: 'added', from: 'c', to: 'a', answer: 'rejected' }], reordered: false });
    expect(ways({ ...line, edges: [{ ...edge('a', 'b'), data: { condition: { kind: 'always' } } }, edge('b', 'c')] })).toEqual({ ways: [{ what: 'changed', from: 'a', to: 'b' }], reordered: false });

    const between = agent([step('a'), step('new'), step('b'), step('c')], [edge('a', 'new'), edge('new', 'b'), edge('b', 'c')]);
    expect(ways(between)).toEqual({ ways: [], reordered: false });
    expect(ways(line, between)).toEqual({ ways: [], reordered: false });

    const start = agent([step('s'), ...line.nodes], [edge('s', 'a'), ...line.edges]);
    expect(ways({ ...start, edges: [edge('s', 'b'), edge('b', 'a'), edge('a', 'c')] }, start)).toEqual({ ways: [], reordered: true });
  });

  it('does not name what FLUJO notes itself', () => {
    const before = agent([step('one', { boundModel: 'm1', modelName: 'model-one' })]);
    const after = agent([step('one', { boundModel: 'm2', modelName: 'model-two', nameIsCustom: true })]);
    expect(flowDifference(before, after).changed).toEqual([{ step: 'one', values: ['properties.boundModel'] }]);
  });
});

describe('one text of two people', () => {
  it.each([
    ['the first and the last sentence', 'One. Two. Three.', 'One! Two. Three.', 'One. Two. Three!', 'One! Two. Three!'],
    ['sentences next to each other', 'One. Two.', 'One! Two.', 'One. Two!', 'One! Two!'],
    ['a sentence taken out and one put in elsewhere', 'One. Two. Three.', 'Two. Three.'.replace('Two', ' Two'), 'One. Two. Three. Four.', ' Two. Three. Four.'],
    ['lines', 'one\n\ntwo\nthree', 'ONE\n\ntwo\nthree', 'one\n\ntwo\nthree\nfour', 'ONE\n\ntwo\nthree\nfour'],
    ['a language without spaces', '一。二。三。', '一！二。三。', '一。二。四。', '一！二。四。'],
  ])('keeps both changes: %s', (_what, base, mine, theirs, both) => {
    expect(mergeTexts(base, mine, theirs)).toBe(both);
    expect(mergeTexts(base, theirs, mine)).toBe(both);
  });

  it.each([
    ['the same sentence', 'One. Two.', 'One. Two a.', 'One. Two b.'],
    ['one word', 'one', 'two', 'three'],
    ['both write on at the end', 'One.', 'One. Mine.', 'One. Theirs.'],
    ['one rewrote all of it', 'One. Two.', 'Something else.', 'One. Two!'],
    ['one put a sentence in where the other wrote', 'One. Two.', 'One. Mine. Two.', 'One. Two!'],
    ['one goes on after the sentence the other took out', 'One. Two.', 'One.', 'One. Two. Three.'],
  ])('leaves it to a person: %s', (_what, base, mine, theirs) => {
    expect(mergeTexts(base, mine, theirs)).toBeUndefined();
  });

  it.each([
    ['a sentence between', 'One. Two.', 'One. New. Two. More.', 'One. New. Two.'],
    ['the same one more at the end', 'One. Two.', 'One. New. Two. More.', 'One. Two. More.'],
    ['the same other sentence', 'One. Two.', 'One! Two. More.', 'One! Two.'],
  ])('is the text that already has the change of the other: %s', (_what, base, further, earlier) => {
    expect(mergeTexts(base, further, earlier)).toBe(further);
    expect(mergeTexts(base, earlier, further)).toBe(further);
  });

  it('is my text when they changed nothing', () => {
    const texts = fc.array(fc.constantFrom('A.', ' B.', ' C!', '\nD', ' e'), { maxLength: 6 }).map(parts => parts.join(''));
    fc.assert(fc.property(texts, texts, (base, mine) => {
      expect(mergeTexts(base, mine, base) ?? mine).toBe(mine);
    }));
  });
});

describe('places in an agent', () => {
  const values = fc.array(fc.record({ id: fc.constantFrom('a', 'b', 'c'), text: fc.constantFrom('x', 'y'), tools: fc.array(fc.constantFrom('p', 'q'), { maxLength: 2 }) }), { maxLength: 3 })
    .map(items => agent([...new Map(items.map(({ id, ...properties }) => [id, step(id, properties)])).values()]));

  it('names all that differs, and setting those makes the same agent', () => {
    fc.assert(fc.property(values, values, (before, after) => {
      const byId = ({ nodes, ...rest }: Flow) => ({ ...rest, nodes: Object.fromEntries(nodes.map(node => [node.id, node])) });
      const steps = after.nodes.reduce((flow, node) => valueAt(flow, ['nodes', node.id]) ? flow : withValueAt(flow, ['nodes', node.id], node), before);
      const made = placesThatDiffer(steps, after).reduce((flow, place) => withValueAt(flow, place, valueAt(after, place)), steps);
      expect(isSame(byId(made), byId(after))).toBe(true);
    }));
  });

  it('leaves the agent as it is when the step is gone', () => {
    const flow = agent([step('one')]);
    expect(withValueAt(flow, ['nodes', 'gone', 'data', 'label'], 'x')).toEqual(flow);
  });
});
