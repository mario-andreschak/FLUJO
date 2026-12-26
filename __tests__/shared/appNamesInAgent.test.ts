import type { Flow } from '@/shared/types/flow';
import { agentWithAppNames, appsNamedInAgent } from '@/utils/shared/appNamesInAgent';

const agent = (...properties: object[]) => ({
  id: 'agent', name: 'Agent', edges: [],
  nodes: properties.map((entry, index) => ({ id: `${index}`, type: 'process', position: { x: 0, y: 0 }, data: { label: 'mail', type: 'process', properties: entry } })),
}) as unknown as Flow;
const names = new Map([['mail', 'letters']]);
const renamed = (properties: object) => agentWithAppNames(agent(properties), names).nodes[0].data.properties;

it.each([
  ['a step with the app', { boundServer: 'mail', enabledTools: ['mail'] }, { boundServer: 'letters', enabledTools: ['mail'] }],
  ['a call written into a step', { entries: [{ kind: 'toolCall', serverName: 'mail', toolName: 'mail' }] }, { entries: [{ kind: 'toolCall', serverName: 'letters', toolName: 'mail' }] }],
  ['a tool in a text', { promptTemplate: 'Use ${tool:mail__send} for mail.' }, { promptTemplate: 'Use ${tool:letters__send} for mail.' }],
  ['a file in a text', { promptTemplate: '${resource:mail__file:///a__b}!' }, { promptTemplate: '${resource:letters__file:///a__b}!' }],
  ['the app in a text', { promptTemplate: 'Ask @app[mail].' }, { promptTemplate: 'Ask @app[letters].' }],
])('gives %s the new name, and changes nothing else', (_, before, after) => {
  expect(renamed(before)).toEqual(after);
});

it('leaves other apps, and references that the new name cannot stand in', () => {
  const other = { boundServer: 'mailbox', promptTemplate: '${tool:mailbox__send} @app[mailbox]' };
  expect(renamed(other)).toEqual(other);
  const text = { promptTemplate: '${tool:mail__send}' };
  expect(agentWithAppNames(agent(text), new Map([['mail', 'my__letters']])).nodes[0].data.properties).toEqual(text);
});

it('says which apps an agent names, and does not touch it', () => {
  const before = agent({ boundServer: 'mail' }, { promptTemplate: '${tool:files__read} @app[clock]', other: null }, {});
  const copy = structuredClone(before);
  expect(appsNamedInAgent(before)).toEqual(['mail', 'files', 'clock']);
  agentWithAppNames(before, names);
  expect(before).toEqual(copy);
});
