/** Somebody brings a thing back so quickly that it is still being deleted. It stays. */
import type { Flow } from '@/shared/types/flow';
import type { HarnessRun } from '@/shared/types/harness';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';

let mockOnceInTrash: ((id: string) => Promise<void>) | undefined;
jest.mock('@/utils/storage/backend', () => {
  const backend = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend');
  return {
    ...backend,
    saveCollectionItem: async (...[collection, id, item]: Parameters<typeof backend.saveCollectionItem>) => {
      await backend.saveCollectionItem(collection, id, item);
      const bringBack = mockOnceInTrash;
      if (collection !== 'trash' || !bringBack) return;
      mockOnceInTrash = undefined;
      await bringBack(id);
    },
  };
});

import { movePersonaToTrash } from '@/backend/services/enduringAgents';
import { getPersona } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { loadHarnessRun, saveHarnessRun } from '@/backend/services/harness/runStore';
import { putHarnessRunInTrash } from '@/backend/services/harness/service';
import { mcpService } from '@/backend/services/mcp';
import { loadServerConfigs, replaceServerConfigs } from '@/backend/services/mcp/config';
import { deleteMcpServerAndMoveUses } from '@/backend/services/mcp/serverDeletion';
import { listTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { nextTurn } from '../helpers/waitFor';

jest.spyOn(mcpService, 'connectServer').mockResolvedValue({ success: true });

/** The deletion rests this long once the thing is in the trash, so that whoever is quick is through by then if nothing holds them off. */
const TURNS = 5_000;

interface Kind {
  make(): Promise<string>;
  remove(id: string): Promise<unknown>;
  isThere(id: string): Promise<boolean>;
}

const KINDS: Readonly<Record<string, Kind>> = {
  agent: {
    make: async () => {
      const step = (id: string, type: string) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties: {} } });
      await flowService.saveFlow({
        id: 'helper', name: 'Helper', nodes: [step('start', 'start'), step('ask', 'process')], edges: [{ id: 'on', source: 'start', target: 'ask' }],
      } as Flow);
      return 'helper';
    },
    remove: id => deleteFlowAndMoveUses(id, null, null),
    isThere: async id => Boolean(await flowService.getFlow(id)),
  },
  'agent with memory': {
    make: async () => (await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'jim' })).persona.id,
    remove: movePersonaToTrash,
    isThere: async id => Boolean(await getPersona(id)),
  },
  app: {
    make: async () => {
      const app = { name: 'mail', transport: 'stdio', command: 'node', args: [], env: {}, disabled: false, rootPath: '', _buildCommand: '', _installCommand: '' };
      await saveItem(StorageKey.MCP_SERVERS, { mail: app as unknown as MCPServerConfig });
      return 'mail';
    },
    remove: id => deleteMcpServerAndMoveUses(id, null, null),
    isThere: async (id) => {
      const apps = await loadServerConfigs();
      return Array.isArray(apps) && apps.some(({ name }) => name === id);
    },
  },
  'test of instructions': {
    make: async () => {
      const id = '00000000-0000-4000-8000-000000000001';
      await saveHarnessRun({
        id, createdAt: 1, updatedAt: 2, status: 'completed', origin: 'manual', lessonScope: 'scratch', candidates: [], input: { name: 'Kinder answers' },
      } as unknown as HarnessRun);
      return id;
    },
    remove: putHarnessRunInTrash,
    isThere: async id => Boolean(await loadHarnessRun(id)),
  },
};

it('app: its settings change while it is being deleted, and who saw it in the trash before brings it back with the new ones', () => (
  runWithWorkspace(`back-while-it-goes-${process.pid}-settings`, async () => {
    const { make, remove } = KINDS.app;
    let seen = '';
    mockOnceInTrash = async (entry) => {
      seen = entry;
      const apps = await loadServerConfigs() as MCPServerConfig[];
      await replaceServerConfigs(new Map(apps.map(app => [app.name, { ...app, alwaysOn: true }])));
    };

    expect(await remove(await make())).toMatchObject({ status: 'deleted', deleted: { trashId: seen } });
    await restoreDeletedEntity(seen);

    expect(await loadServerConfigs()).toEqual([expect.objectContaining({ name: 'mail', alwaysOn: true })]);
    expect(await listTrash()).toEqual([]);
  })
));

it.each(Object.keys(KINDS))('%s: who brings it back while it is still being deleted has it', kind => (
  runWithWorkspace(`back-while-it-goes-${process.pid}-${kind.replaceAll(' ', '-')}`, async () => {
    const { make, remove, isThere } = KINDS[kind];
    const id = await make();
    let bringingBack: Promise<unknown> | undefined;
    mockOnceInTrash = async (entry) => {
      let isBack = false;
      bringingBack = restoreDeletedEntity(entry).finally(() => { isBack = true; });
      for (let turn = 0; turn < TURNS && !isBack; turn++) await nextTurn();
    };

    await remove(id);
    await bringingBack;

    expect(bringingBack).toBeDefined();
    expect(await isThere(id)).toBe(true);
    expect(await listTrash()).toEqual([]);
  })
));
