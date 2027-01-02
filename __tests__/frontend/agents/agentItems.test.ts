import { filtered, searched, waysToLook } from '@/frontend/components/shared/list/lens';
import { agentItems, agentLens, type AgentItem } from '@/frontend/components/Agents/list/agentItems';
import type { PersonaSummary } from '@/frontend/services/personas/summary';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import { shownIn, t } from '../list/shownIn';

const row = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({ id, name: id, models: [], needsAi: false, steps: 1, missingApps: [], ...more });
const memory = (id: string, more: object = {}) => ({ id, name: id, mission: 'Remembers', status: 'up-next', ...more }) as unknown as PersonaSummary;
const items = (agents: AgentRow[], withMemory: PersonaSummary[] = [], unfinished: PersonaCreationDraft[] = []) =>
  agentItems({ agents, withMemory, unfinished, nameOfAi: id => `AI ${id}` });
const names = (list: readonly AgentItem[]) => list.map(({ name }) => name);
const lens = agentLens(t);

describe('The list of agents', () => {
  it('shows the agents of one with memory as a part of it', () => {
    const list = items([row('Mail'), row('Mia: memory', { personaId: 'mia', models: ['m1'], usedAt: 5 }), row('Mia: main', { personaId: 'mia', models: ['m1', 'm2'], usedAt: 9, needsAi: true })], [memory('mia', { status: 'working' })]);
    expect(names(list)).toEqual(['Mail', 'mia']);
    expect(list[1]).toMatchObject({ kind: 'memory', ais: ['AI m1', 'AI m2'], usedAt: 9, needsAi: true, state: 'working' });
  });

  it('shows starred ones first, then the others, then the folders in the order of their names', () => {
    const list = items([row('Zoe', { folder: 'Work' }), row('Anna'), row('Ben', { favorite: true }), row('Cleo', { folder: ' Home ' })]);
    expect(shownIn(lens, list)).toEqual([[undefined, 'Ben', 'Anna'], ['Home', 'Cleo'], ['Work', 'Zoe']]);
  });

  it('sorts by last used and by newest, with the never used ones last', () => {
    const list = items([row('Old', { usedAt: 1, createdAt: 3 }), row('Never', { createdAt: 9 }), row('New', { usedAt: 5, createdAt: 1 })]);
    expect(shownIn(lens, list, { sort: 'used' })).toEqual([[undefined, 'New', 'Old', 'Never']]);
    expect(shownIn(lens, list, { sort: 'newest' })).toEqual([[undefined, 'Never', 'Old', 'New']]);
  });

  it('groups by AI, with the ones without an AI at the end', () => {
    const list = items([row('A'), row('B', { models: ['z'] }), row('C', { models: ['b'] })]);
    expect(shownIn(lens, list, { group: 'ai' })).toEqual([['AI b', 'C'], ['AI z', 'B'], [t('agents.noAi'), 'A']]);
  });

  it('filters by kind, by AI and by what is missing', () => {
    const draft = { id: 'draft', createdAt: 1, payload: { name: 'Half', mission: '' } } as unknown as PersonaCreationDraft;
    const list = items([row('A', { models: ['z'] }), row('B', { needsAi: true })], [memory('mia')], [draft]);
    const { facets } = waysToLook(lens, t);
    const found = (picked: Record<string, string[]>) => names(filtered(list, facets, picked));
    expect(found({ kind: ['memory', 'unfinished'] })).toEqual(['mia', 'Half']);
    expect(found({ ai: ['AI z'] })).toEqual(['A']);
    expect(found({ state: ['problem'] })).toEqual(['B']);
    expect(found({ kind: ['agent'], ai: [''] })).toEqual(['B']);
  });

  it('finds an agent by its name, what it does, its folder and its AI', () => {
    const list = items([row('Mail', { description: 'Answers letters' }), row('Web', { folder: 'Research' }), row('Code', { models: ['m1'] })]);
    const find = (search: string) => names(searched(list, search, item => [lens.nameOf(item), lens.folderOf(item), ...lens.textsOf(item)]));
    expect(find('LETTERS')).toEqual(['Mail']);
    expect(find('resea')).toEqual(['Web']);
    expect(find('m1 ai')).toEqual(['Code']);
    expect(find('  ')).toEqual(['Mail', 'Web', 'Code']);
  });
});
