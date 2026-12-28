import { listVersions } from '@/backend/services/enduringAgents/personaVersions';
import { duplicatePersona } from '@/backend/services/enduringAgents/personaCopy';
import { grantPersonaAppAccess } from '@/backend/services/enduringAgents/personaAppGrants';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { readPersonaComposition } from '@/backend/services/enduringAgents/personaComposition';
import { getPersona, listMemoryItems, listPersonaAppGrants } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import type { PersonaComposition } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

const inWorkspace = <T>(work: () => T) => runWithWorkspace(`persona-duplicate-${process.pid}`, work);

const research = {
  id: 'research', name: 'Research', behaviorRules: [],
  nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'start', type: 'start', properties: { promptTemplate: 'Go.' } } },
    { id: 'work', type: 'process', position: { x: 200, y: 0 }, data: { label: 'work', type: 'process', properties: { promptTemplate: 'Look it up.', boundModel: 'model-test' } } },
    { id: 'end', type: 'finish', position: { x: 400, y: 0 }, data: { label: 'end', type: 'finish', properties: {} } },
  ],
  edges: [{ id: 'a', source: 'start', target: 'work' }, { id: 'b', source: 'work', target: 'end' }],
} as unknown as Flow;

const flowsOf = ({ coreFlowRef, behaviors }: PersonaComposition) => [
  coreFlowRef!, ...behaviors.map(({ binding }) => binding?.mode === 'persona_copy' ? binding.personaFlowRef : 'shared'),
];
const whatItDoes = async (composition: PersonaComposition) => Promise.all(flowsOf(composition).map(async id => (
  (await flowService.getFlow(id))!.nodes.map(({ type, data }) => [type, data.properties])
)));

it('makes a second agent with its own copy of every part, and without what the first one remembers', () => inWorkspace(async () => {
  await flowService.saveFlow(research);
  await mcpService.updateServerConfig('notes', {
    name: 'notes', transport: 'streamable', serverUrl: 'https://notes.example/mcp', disabled: false, rootPath: '', env: {},
  } as unknown as MCPServerConfig, { add: true });
  const { persona: { id } } = await createPersonaFromRole({
    name: 'Ada', mission: 'Know everything about ships.', behaviorFlowRefs: ['research'], appRefs: [],
    initialMemories: [{ content: 'The person likes short answers.' }],
  });
  await grantPersonaAppAccess(id, { mcpServerName: 'notes', enabledTools: ['read'] });
  await updatePersonaSettings(id, { favorite: true, folder: 'Office' });
  const before = await getPersona(id);
  const parts = (await readPersonaComposition(id))!;

  const copy = await duplicatePersona(id, { name: 'Ada copy' });

  expect(copy).toMatchObject({
    name: 'Ada copy', mission: 'Know everything about ships.', roleVersionId: before!.roleVersionId,
    favorite: true, folder: 'Office', lifecycleState: 'idle', provisioningState: 'ready', coreMemoryItemIds: [],
  });
  expect(copy.id).not.toBe(id);
  const copied = (await readPersonaComposition(copy.id))!;
  expect(copied.behaviors.map(({ name }) => name)).toEqual(parts.behaviors.map(({ name }) => name));
  expect(copied.behaviors.map(({ name }) => name)).toContain('Research');
  expect(await whatItDoes(copied)).toEqual(await whatItDoes(parts));
  expect(flowsOf(copied).filter(flow => flowsOf(parts).includes(flow))).toEqual([]);
  for (const flow of flowsOf(copied)) {
    expect(await flowService.getFlow(flow)).toMatchObject({ name: expect.stringContaining('Ada copy'), personaOwnership: { personaId: copy.id } });
  }
  expect((await listPersonaAppGrants(copy.id)).map(({ mcpServerName, enabledTools }) => [mcpServerName, enabledTools])).toEqual([['notes', ['read']]]);
  expect(await listMemoryItems(copy.id)).toEqual([]);
  expect((await listVersions('persona', copy.id)).versions).toEqual([]);
  expect(await getPersona(id)).toEqual(before);
}));
