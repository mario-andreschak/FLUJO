import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { appsOfStep, modelUsage, subflowStepTargets, whereUsedHref } from '@/utils/shared/whereUsed';

const flows = [
  { id: 'b', name: 'Beta agent', nodes: [
    { data: { type: 'process', properties: { boundModel: 'sonnet' } } },
  ] },
  { id: 'a', name: 'Alpha agent', nodes: [
    { data: { type: 'process', properties: { boundModel: 'sonnet' } } },
    { data: { type: 'process', properties: { boundModel: 'sonnet' } } },
  ] },
  { id: 'helper', name: 'Helper', nodes: [{ data: { type: 'process', properties: { boundModel: 'opus' } } }] },
];

describe('where-used (#1278)', () => {
  it('lists each agent once per model, sorted by name, plus fallback policies', () => {
    const usage = modelUsage(flows, [{ id: 'policy', displayName: 'Fast then strong', fallbackPolicy: { modelIds: ['sonnet', 'opus'] } }]);
    expect(usage.sonnet.map(ref => `${ref.kind}:${ref.name}`)).toEqual(['flow:Alpha agent', 'flow:Beta agent', 'policy:Fast then strong']);
    expect(usage.opus.map(ref => ref.name)).toEqual(['Fast then strong', 'Helper']);
    expect(usage.unused).toBeUndefined();
  });

  it('names the agent with memory instead of its inner parts, once', () => {
    const part = (id: string) => ({ id, name: `Rosa ${id}`, personaOwnership: { personaId: 'rosa' }, nodes: [{ data: { type: 'process', properties: { boundModel: 'opus' } } }] });
    expect(modelUsage([part('Core'), part('Primary')], [], [{ id: 'rosa', name: 'Rosa' }]).opus).toEqual([{ kind: 'persona', id: 'rosa', name: 'Rosa' }]);
  });

  it('names the automations that ask an AI themselves, for the work or for their condition', () => {
    const automation = (id: string, more: Partial<PlannedExecution>) => ({ id, name: `Automation ${id}`, trigger: { type: 'schedule' }, ...more }) as PlannedExecution;
    const usage = modelUsage([], [], [], [
      automation('works', { modelId: 'opus', aiGate: { mode: 'llm-gate', condition: 'new', modelId: 'opus' } }),
      automation('checks', { flowId: 'a', aiGate: { mode: 'llm-gate', condition: 'new', modelId: 'sonnet' } }),
      automation('agent', { flowId: 'a', aiGate: { mode: 'flow-gate', condition: 'new', flowId: 'b' } }),
    ]);
    expect(usage).toEqual({
      opus: [{ kind: 'automation', id: 'works', name: 'Automation works' }], sonnet: [{ kind: 'automation', id: 'checks', name: 'Automation checks' }],
    });
  });

  it('knows every agent a step calls, also side by side and when only the node has the type (#1389)', () => {
    expect(subflowStepTargets({ data: { type: 'subflow', properties: { subflowId: 'helper', parallelSubflowIds: ['helper', 'other'] } } })).toEqual(['helper', 'other']);
    expect(subflowStepTargets({ type: 'subflow', data: { properties: { subflowId: 'third' } } })).toEqual(['third']);
    expect(subflowStepTargets({ data: { type: 'process', properties: { subflowId: 'helper' } } })).toEqual([]);
  });

  it('names the apps of a step, its own and those given to it', () => {
    expect(appsOfStep({ data: { type: 'mcp', properties: { boundServer: 'gmail' } } })).toEqual(['gmail']);
    expect(appsOfStep({ data: { type: 'process', properties: { mcpNodes: [{ properties: { boundServer: 'gmail' } }, { properties: { boundServer: 'bash' } }] } } }))
      .toEqual(['gmail', 'bash']);
    expect(appsOfStep({ data: null })).toEqual([]);
  });

  it('links an agent to its editor and a policy to the model dialog', () => {
    expect(whereUsedHref({ kind: 'flow', id: 'a b', name: 'x' })).toBe('/flows?flow=a%20b&mode=edit');
    expect(whereUsedHref({ kind: 'policy', id: 'p', name: 'x' })).toBe('/models?edit=p');
    expect(whereUsedHref({ kind: 'persona', id: 'j', name: 'x' })).toBe('/personas/j');
    expect(whereUsedHref({ kind: 'automation', id: 'n', name: 'x' })).toBe('/automation/triggers?automation=n');
  });
});
