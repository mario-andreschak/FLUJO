import type { Model } from '@/shared/types/model';

const bindings = jest.fn();
const revisions = new Map<string, unknown>();
let models: Model[] = [];
jest.mock('@/backend/services/enduringAgents/store', () => ({
  listBehaviorBindings: (...args: unknown[]) => bindings(...args),
  getBehaviorRevision: async (id: string) => revisions.get(id) ?? null,
}));
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: async () => models } }));

import { personaGuidanceIsLight } from '@/backend/services/enduringAgents/personaGuidance';

const step = (id: string, boundModel?: string) => ({ id, type: 'process', position: { x: 0, y: 0 }, data: { label: id, type: 'process', properties: boundModel ? { boundModel } : {} } });
const revision = (id: string, ...nodes: unknown[]) => revisions.set(id, { id, flowSnapshot: { id: `flow-${id}`, name: id, nodes, edges: [] } });
const opus = (guidance?: Model['guidance']): Model => ({ id: 'opus', name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic', ApiKey: '', ...(guidance ? { guidance } : {}) });

describe('a Persona goal round is Light only when every AI step of every Behavior gets Light (#1701)', () => {
  beforeEach(() => {
    revisions.clear();
    bindings.mockResolvedValue([{ id: 'b1', activeRevisionId: 'r1' }, { id: 'b2', activeRevisionId: 'r2' }]);
  });

  it('is Light when every step model was chosen Light', async () => {
    models = [opus('light')];
    revision('r1', step('a', 'opus'), { id: 'start', type: 'start', data: {} });
    revision('r2', step('b', 'opus'));
    await expect(personaGuidanceIsLight('persona')).resolves.toBe(true);
  });

  it('stays Full when one step model gets Full, a model is missing, or there are no AI steps', async () => {
    models = [opus('light'), { id: 'local', name: 'qwen3:30b', provider: 'ollama', ApiKey: '' }];
    revision('r1', step('a', 'opus'));
    revision('r2', step('b', 'local'));
    await expect(personaGuidanceIsLight('persona')).resolves.toBe(false);

    revision('r2', step('b', 'gone'));
    await expect(personaGuidanceIsLight('persona')).resolves.toBe(false);

    bindings.mockResolvedValue([]);
    await expect(personaGuidanceIsLight('persona')).resolves.toBe(false);
  });

  it('stays Full while no evidence is recorded and nobody chose Light', async () => {
    models = [opus()];
    revision('r1', step('a', 'opus'));
    revision('r2', step('b', 'opus'));
    await expect(personaGuidanceIsLight('persona')).resolves.toBe(false);
  });
});
