/**
 * A model saved on someone's behalf (a copy into a team workspace, a restored version, a copy from another
 * machine) with the real model service: a stored key stays at the address it was saved for, and the answer says
 * that a key is needed.
 */
import type { Model } from '@/shared/types/model';
import type { FleetTransferItem } from '@/shared/types/fleet';

const stored: Record<string, Record<string, unknown>> = {};
const mockHere = () => {
  const { getCurrentWorkspace } = jest.requireActual<typeof import('@/utils/workspace')>('@/utils/workspace');
  return stored[getCurrentWorkspace()] ??= {};
};
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: async (key: string, fallback: unknown) => structuredClone(mockHere()[key] ?? fallback),
  saveItem: async (key: string, value: unknown) => { mockHere()[key] = structuredClone(value); },
}));
jest.mock('@/utils/workspace', () => ({ ...jest.requireActual('@/utils/workspace'), ensureWorkspaceDirs: async () => '' }));
jest.mock('@/backend/services/model/encryption', () => ({ encryptApiKey: async (key: string) => `encrypted:${key}` }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: async () => [] } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { loadServerConfigs: async () => [] } }));
jest.mock('@/backend/services/accounts/store', () => ({
  ...jest.requireActual('@/backend/services/accounts/store'), appendAudit: async () => undefined,
}));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: async () => ({ card: { name: 'Laptop' } }) }));
jest.mock('@/backend/services/sharedItems/guard', () => ({ recordChange: async () => null }));
const mockSnapshot = jest.fn();
jest.mock('@/backend/services/sharedItems/history', () => ({
  getHistoryEntry: async () => ({ entryId: 'older', snapshot: mockSnapshot() }),
}));

import { MASKED_API_KEY } from '@/shared/types/constants';
import { StorageKey } from '@/shared/types/storage';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import type { SharedEditor } from '@/backend/services/sharedItems/guard';
import { copySharedItem } from '@/backend/services/sharedItems/teamCopy';
import { restoreHistoryEntry } from '@/backend/services/sharedItems/restore';
import { receiveItems } from '@/backend/services/fleet/receive';

const editor = { user: { id: 'u_anna000000000000000', displayName: 'Anna' }, workspace: 'sales-ws' } as unknown as SharedEditor;
const variable = '${global:OPENAI_KEY}';
const home = 'https://api.openai.com/v1';
const gateway = 'https://gateway.example/v1';
const model = (over: Partial<Model> = {}): Model => ({
  id: 'm1', name: 'gpt', displayName: 'Writer', provider: 'openai', baseUrl: home, ApiKey: 'encrypted:sk', ...over,
});
const put = (workspace: string, models: Model[]) => {
  stored[workspace] = { [StorageKey.MODELS]: models, [StorageKey.GLOBAL_ENV_VARS]: { OPENAI_KEY: { value: 'encrypted:v' } } };
};
const modelsIn = (workspace: string) => stored[workspace][StorageKey.MODELS] as Model[];

describe('a copy into a team workspace', () => {
  const copy = () => runWithWorkspace('anna-ws', () => copySharedItem({ kind: 'model', id: 'm1', targetWorkspace: 'sales-ws', editor }));

  it('asks for the key when the team uses the variable of the same name elsewhere', async () => {
    put('anna-ws', [model({ baseUrl: gateway, ApiKey: variable })]);
    put('sales-ws', [model({ id: 'team', displayName: 'Team', ApiKey: variable })]);
    const { copied, missingValues } = await copy();
    expect(modelsIn('sales-ws').find(item => item.id === copied.id)?.ApiKey).toBe('');
    expect(missingValues).toEqual([{ field: 'API key', hint: 'The saved key belongs to api.openai.com. Enter the key to use here.' }]);
  });

  it('is complete when the team uses the variable at the same address', async () => {
    put('anna-ws', [model({ ApiKey: variable })]);
    put('sales-ws', [model({ id: 'team', displayName: 'Team', ApiKey: variable })]);
    const { copied, missingValues } = await copy();
    expect(modelsIn('sales-ws').find(item => item.id === copied.id)?.ApiKey).toBe(variable);
    expect(missingValues).toEqual([]);
  });
});

describe('a restored version', () => {
  const restore = () => runWithWorkspace('sales-ws', () => restoreHistoryEntry(editor, 'model', 'm1', 'older'));

  it.each([['a key', 'encrypted:sk', MASKED_API_KEY], ['a workspace variable', variable, variable]])(
    'keeps %s at the same address, and says which one is missing at another', async (_, ApiKey, inHistory) => {
      put('sales-ws', [model({ ApiKey })]);
      mockSnapshot.mockReturnValue(model({ displayName: 'Older', ApiKey: inHistory }));
      expect(await restore()).not.toHaveProperty('keyNeeded');
      expect(modelsIn('sales-ws')[0]).toMatchObject({ displayName: 'Older', ApiKey });

      mockSnapshot.mockReturnValue(model({ displayName: 'Oldest', baseUrl: gateway, ApiKey: inHistory }));
      expect(await restore()).toMatchObject({ keyNeeded: 'api.openai.com', item: { displayName: 'Oldest', ApiKey: '' } });
      expect(modelsIn('sales-ws')[0]).toMatchObject({ displayName: 'Oldest', baseUrl: gateway, ApiKey: '' });
    });
});

it('a copy from another machine at another address waits for a yes, then leaves the key of this machine out and says so', async () => {
  put(DEFAULT_WORKSPACE, [model()]);
  const item: FleetTransferItem = {
    item: { kind: 'model', id: 'm1' }, name: 'm1', carriesSecrets: false, data: model({ baseUrl: gateway, ApiKey: '' }),
  };
  const receive = async (replace: boolean) =>
    (await receiveItems({ peerId: 'm_abcdefghijklmnopqrstuvwxyz', scopes: ['manage'] }, { items: [{ ...item, replace }] })).results[0];
  expect(await receive(false)).toMatchObject({ ok: false, problem: { code: 'KEY_STAYS' } });
  expect(modelsIn(DEFAULT_WORKSPACE)[0]).toMatchObject({ baseUrl: home, ApiKey: 'encrypted:sk' });
  expect(await receive(true)).toMatchObject({ ok: true, notice: 'The saved key belongs to api.openai.com. Enter the key to use here.' });
  expect(modelsIn(DEFAULT_WORKSPACE)[0]).toMatchObject({ baseUrl: gateway, ApiKey: '' });
});
