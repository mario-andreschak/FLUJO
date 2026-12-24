import { distinctFlowNames, distinctModelNames, distinctTeamNames, distinctWorkspaceNames } from '@/utils/shared/distinctNames';

const shown = (names: Map<string, string>) => [...names.values()];

it('adds nothing to a name that only one has, and the first difference to equal ones', () => {
  expect(shown(distinctModelNames([
    { id: '1', name: 'a', displayName: 'Lead', provider: 'openrouter', adapter: 'openai' },
    { id: '2', name: 'a', displayName: 'lead', provider: 'anthropic', adapter: 'anthropic' },
    { id: '3', name: 'a', displayName: 'Helper' },
  ]))).toEqual(['Lead (OpenRouter)', 'lead (Anthropic (Native))', 'Helper']);
  expect(shown(distinctModelNames([
    { id: '1', name: 'gpt-6', displayName: 'Lead', provider: 'openai' },
    { id: '2', name: 'gpt-6-mini', displayName: 'Lead', provider: 'openai' },
  ]))).toEqual(['Lead (gpt-6)', 'Lead (gpt-6-mini)']);
  expect(shown(distinctFlowNames([
    { id: '1', name: 'Research', folder: 'Sales' }, { id: '2', name: 'Research' },
  ]))).toEqual(['Research (Sales)', 'Research']);
  expect(shown(distinctFlowNames([
    { id: '1', name: 'Research' }, { id: '2', name: 'Research', apiName: 'Research-2' },
  ]))).toEqual(['Research', 'Research (Research-2)']);
  expect(shown(distinctWorkspaceNames([
    { name: 'research' }, { name: 'research-2', title: 'research' }, { name: 'x', title: 'Kunden Süd' },
  ]))).toEqual(['research', 'research (research-2)', 'Kunden Süd']);
  expect(shown(distinctTeamNames([
    { id: '1', name: 'Support', people: '' }, { id: '2', name: 'Support', people: '' }, { id: '3', name: 'Ops', people: 'Ana' },
  ]))).toEqual(['Support', 'Support (2)', 'Ops']);
});
