import { agentItems, findItems, sectionsOf, type AgentItem } from '@/frontend/components/Agents/list/agentItems';
import type { PersonaSummary } from '@/frontend/services/personas/summary';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';

const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({ id, name: id, models: [], needsAi: false, missingApps: [], ...more });
const memory = (id: string, more: object = {}) => ({ id, name: id, mission: 'Remembers', status: 'up-next', ...more }) as unknown as PersonaSummary;
const items = (agents: AgentRow[], withMemory: PersonaSummary[] = [], unfinished: PersonaCreationDraft[] = []) =>
  agentItems({ agents, withMemory, unfinished, nameOfAi: id => `AI ${id}` });
const names = (list: readonly AgentItem[]) => list.map(({ name }) => name);
const shown = (list: AgentItem[], view: Parameters<typeof sectionsOf>[1]) => sectionsOf(list, view, 'Without an AI').map(({ title, items: some }) => [title, names(some)]);

describe('The list of agents', () => {
  it('shows the agents of one with memory as a part of it', () => {
    const list = items([row('Mail'), row('Mia: memory', { personaId: 'mia', models: ['m1'], usedAt: 5 }), row('Mia: main', { personaId: 'mia', models: ['m1', 'm2'], usedAt: 9, needsAi: true })], [memory('mia', { status: 'working' })]);
    expect(names(list)).toEqual(['Mail', 'mia']);
    expect(list[1]).toMatchObject({ kind: 'memory', ais: ['AI m1', 'AI m2'], usedAt: 9, needsAi: true, state: 'working' });
  });

  it('shows starred ones first, then the others, then the folders in the order of their names', () => {
    const list = items([row('Zoe', { folder: 'Work' }), row('Anna'), row('Ben', { favorite: true }), row('Cleo', { folder: ' Home ' })]);
    expect(shown(list, 'all')).toEqual([[undefined, ['Ben', 'Anna']], ['Home', ['Cleo']], ['Work', ['Zoe']]]);
  });

  it('sorts by last used and by newest, with the never used ones last', () => {
    const list = items([row('Old', { usedAt: 1, createdAt: 3 }), row('Never', { createdAt: 9 }), row('New', { usedAt: 5, createdAt: 1 })]);
    expect(shown(list, 'used')).toEqual([[undefined, ['New', 'Old', 'Never']]]);
    expect(shown(list, 'newest')).toEqual([[undefined, ['Never', 'Old', 'New']]]);
  });

  it('groups by AI, with the ones without an AI at the end', () => {
    const list = items([row('A'), row('B', { models: ['z'] }), row('C', { models: ['b'] })]);
    expect(shown(list, 'ai')).toEqual([['AI b', ['C']], ['AI z', ['B']], ['Without an AI', ['A']]]);
  });

  it('shows only the ones with memory, with the unfinished ones', () => {
    const draft = { id: 'draft', createdAt: 1, payload: { name: 'Half', mission: '' } } as unknown as PersonaCreationDraft;
    expect(shown(items([row('A')], [memory('mia')], [draft]), 'memory')).toEqual([[undefined, ['Half', 'mia']]]);
    expect(shown(items([row('A')]), 'memory')).toEqual([]);
  });

  it('finds an agent by its name, what it does, its folder and its AI', () => {
    const list = items([row('Mail', { description: 'Answers letters' }), row('Web', { folder: 'Research' }), row('Code', { models: ['m1'] })]);
    expect(names(findItems(list, 'LETTERS'))).toEqual(['Mail']);
    expect(names(findItems(list, 'resea'))).toEqual(['Web']);
    expect(names(findItems(list, 'ai m1'))).toEqual(['Code']);
    expect(findItems(list, '  ')).toBe(list);
  });
});
