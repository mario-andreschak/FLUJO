/**
 * Regression tests for the backup/restore routes (issue: backup zips silently
 * omitted all configuration because the backup route read raw files from a
 * legacy <cwd>/storage/ directory instead of going through the storage
 * backend, which persists to <cwd>/db/).
 *
 * The storage backend is mocked at the module boundary so tests never touch
 * the real db/ directory; the routes' own logic — selection mapping, zip
 * layout, error tolerance — runs for real.
 */
import type { NextRequest } from 'next/server';
import JSZip from 'jszip';
import { StorageKey } from '@/shared/types/storage';

// These fixtures test archive content and Persona preflight after unlocking.
// Real private-profile lock enforcement has its own API/lock suites.
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
// Keep real local/Persona checks, while owner session authorization is covered separately.
jest.mock('@/backend/services/security/ownerAccess', () => ({ ...jest.requireActual('@/backend/services/security/ownerAccess'), assertOwnerRequest: () => null }));

// Match the collection-backed fixture below at the authoring boundary as well.
// Real filesystem locking/ownership is covered by personaOwnedFlows and its
// process tests; this suite exercises the actual backup/restore route logic.
jest.mock('@/backend/services/flow/personaOwnedFlows', () => ({
  ...jest.requireActual('@/backend/services/flow/personaOwnedFlows'),
  withFlowMutationLock: async (task: () => Promise<unknown>) => task(),
  readStoredFlow: async (id: string) => {
    const stored = await jest.requireMock('@/utils/storage/backend').loadCollectionItem('flows', id, null);
    return stored ? jest.requireActual('@/shared/types/enduringAgent').FlowSnapshotSchema.parse(stored) : null;
  },
}));

jest.mock('@/backend/services/enduringAgents/store', () => ({
  getPersona: jest.fn(async (id: string) => id === 'alive' ? { id } : null),
  getPersonaDeletionTombstone: jest.fn(async (id: string) => id === 'deleted' ? { id } : null),
}));

const loadItemMock = jest.fn();
const saveItemMock = jest.fn();
const saveCollectionItemMock = jest.fn();
const loadCollectionItemMock = jest.fn();
// Flows now live one-file-per-flow (db/flows/<id>.json); model that collection
// in memory. Backup aggregates it back into the single array the zip expects,
// and restore imports each flow through flowService (upsert).
const flowFiles = new Map<string, unknown>();
const conversationFiles = new Map<string, unknown>();

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: (key: string, ...args: unknown[]) => key.startsWith('conversations/')
    ? loadCollectionItemMock('conversations', key.slice('conversations/'.length), ...args) : loadItemMock(key, ...args),
  loadItemForBackup: (key: string, ...args: unknown[]) => key.startsWith('conversations/')
    ? loadCollectionItemMock('conversations', key.slice('conversations/'.length), ...args) : loadItemMock(key, ...args),
  listCollectionItemIds: jest.fn(async (collection: string) =>
    [...(collection === 'conversations' ? conversationFiles : flowFiles).keys()]),
  saveItem: (key: string, ...args: unknown[]) => key.startsWith('conversations/')
    ? saveCollectionItemMock('conversations', key.slice('conversations/'.length), ...args) : saveItemMock(key, ...args),
  inItemTurn: (key: string, task: (save: (value: unknown) => Promise<unknown>) => Promise<unknown>) =>
    task(async (value) => saveItemMock(key, value)),
  saveCollectionItem: (...args: unknown[]) => saveCollectionItemMock(...args),
  loadCollectionItem: (...args: unknown[]) => loadCollectionItemMock(...args),
  listCollectionItemEntriesStrict: jest.fn(async (collection: string) =>
    Array.from((collection === 'conversations' ? conversationFiles : flowFiles).entries()).map(([id, item]) => ({ id, item }))),
  listCollectionItems: jest.fn(async (collection: string) =>
    Array.from((collection === 'conversations' ? conversationFiles : flowFiles).values())),
  // loadFlows backfills timestamps from file mtime (#108); model the stats API.
  listCollectionItemsWithStats: jest.fn(async () =>
    Array.from(flowFiles.values()).map((item) => ({ item, mtimeMs: 0 }))),
  deleteCollectionItem: jest.fn(async (_c: string, id: string) => { flowFiles.delete(id); }),
  assertSafeCollectionId: jest.fn((id: string) => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Unsafe collection item id');
  }),
  migrateArrayFileToCollection: jest.fn(async () => 0),
}));

// restore imports flows via flowService.saveFlow, which invalidates the engine
// cache through a lazy import; stub it so the test never loads the real engine.
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { clearFlowCache: jest.fn() },
}));

import { POST as backupPost } from '@/app/api/backup/route';
import { POST as restorePost } from '@/app/api/restore/route';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { invalidSyntheticStateArchives } from '../../scripts/maintainer-synthetic-state.mjs';
const loadRestoredChatMock = jest.fn();
jest.mock('@/backend/services/backups/chatFile', () => {
  const actual = jest.requireActual('@/backend/services/backups/chatFile');
  return { ...actual, readChatFile: (...args: unknown[]) => { loadRestoredChatMock(); return actual.readChatFile(...args); } };
});
const mayStartHostProgramMock = jest.fn();
jest.mock('@/backend/services/accounts/hostAccess', () => ({
  ...jest.requireActual('@/backend/services/accounts/hostAccess'),
  mayStartHostProgram: () => mayStartHostProgramMock(),
}));
const restoreFolderMock = jest.fn();
jest.mock('@/backend/services/workspace/backupRestoreFs', () => ({
  ...jest.requireActual('@/backend/services/workspace/backupRestoreFs'),
  restoreFolderFromZipLinkSafe: (...args: unknown[]) => restoreFolderMock(...args),
}));

const modelsData = [{ id: 'model-1', name: 'Test Model' }];
/** A backup holds no keys. */
const modelsBack = modelsData.map(model => ({ ...model, ApiKey: '' }));
// Flows now carry server-managed timestamps (#108); include them so loadFlows'
// mtime backfill is a no-op and the backup zip round-trips exactly.
const flowsData = [{ id: 'flow-1', name: 'Test Flow', nodes: [], edges: [], createdAt: 1000, updatedAt: 2000 }];
const personaConversationMarkers = [
  ['draft target', { personaTargetId: 'persona_draft' }],
  ['archived evidence', { personaArchived: true }],
  ['frozen instruction context', { personaInstructionContext: { personaId: 'persona_instruction' } }],
  ['legacy Persona summary', { personaOwned: true }],
  ['answers of an agent with memory that somebody else followed', { flowId: 'quick-chat', memoryAgents: ['persona_before'] }],
] as const;

const callBackup = (selections: unknown) => {
  const request = new Request('http://localhost:4200/api/backup', {
    method: 'POST',
    // #131: the route now requires a localhost Host (origin guard).
    headers: { 'content-type': 'application/json', host: 'localhost:4200' },
    body: JSON.stringify({ selections }),
  }) as unknown as NextRequest;
  return backupPost(request);
};

const callRestore = (zipBuffer: ArrayBuffer, selections: string[]) => {
  const formData = new FormData();
  formData.append(
    'file',
    new File([zipBuffer], 'flujo-backup.zip', { type: 'application/zip' })
  );
  formData.append('selections', JSON.stringify(selections));
  const request = new Request('http://localhost:4200/api/restore', {
    method: 'POST',
    // #131: the route now requires a localhost Host (origin guard).
    headers: { host: 'localhost:4200' },
    body: formData,
  }) as unknown as NextRequest;
  return restorePost(request);
};

beforeEach(() => {
  restoreFolderMock.mockReset();
  loadRestoredChatMock.mockReset();
  mayStartHostProgramMock.mockReset().mockResolvedValue(true);
  saveItemMock.mockReset().mockResolvedValue(undefined);
  saveCollectionItemMock.mockReset().mockImplementation(async (collection: string, id: string, val: unknown) => {
    (collection === 'conversations' ? conversationFiles : flowFiles).set(id, val);
  });
  loadCollectionItemMock.mockReset().mockImplementation(
    async (collection: string, id: string, fallback: unknown) => {
      const files = collection === 'conversations' ? conversationFiles : flowFiles;
      return files.has(id) ? files.get(id) : fallback;
    },
  );
  loadItemMock.mockReset().mockImplementation(async (key: StorageKey) => {
    if (key === StorageKey.MODELS) return modelsData;
    return null; // flows are no longer read via loadItem
  });
  // Seed the per-flow collection with the fixture flow(s).
  flowFiles.clear();
  for (const f of flowsData) flowFiles.set((f as { id: string }).id, f);
  conversationFiles.clear();
  conversationFiles.set('conversation-1', { conversationId: 'conversation-1', messages: [{ id: 'u-1', role: 'user', content: 'hello', timestamp: 1 }] });
  conversationFiles.set('conversation-2', { conversationId: 'conversation-2', messages: [] });
  (global as unknown as { __flujo_flowsCache: unknown }).__flujo_flowsCache = null;
  (global as unknown as { __flujo_flowsMigration: unknown }).__flujo_flowsMigration = undefined;
});
afterEach(() => jest.restoreAllMocks());

describe('backup route', () => {
  it('marks failed selections without leaking loader errors', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.MODELS) throw new Error('secret-canary');
      return null;
    });
    const response = await callBackup(['models', 'flows', 'settings']);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const metadata = await zip.file('backup-info.json')!.async('string');
    expect(JSON.parse(metadata)).toMatchObject({ status: 'partial', selectionResults: { models: 'failed', flows: 'completed', settings: 'empty' } });
    expect(metadata).not.toContain('secret-canary');
  });

  it('does not report a metadata-only archive when every selection failed', async () => {
    loadItemMock.mockRejectedValue(new Error('secret-canary'));
    expect((await callBackup(['models', 'settings'])).status).toBe(500);
  });

  it('exports legacy flows with modern disk snapshots winning over legacy and cached values', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => key === StorageKey.FLOWS ? [
      { ...flowsData[0], name: 'legacy-stale' },
      { ...flowsData[0], id: 'legacy-only' },
    ] : null);
    (global as unknown as { __flujo_flowsCache: unknown }).__flujo_flowsCache = [{ ...flowsData[0], name: 'cached-stale' }];
    const response = await callBackup(['flows']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(JSON.parse(await zip.file('storage/flows.json')!.async('string'))).toEqual([flowsData[0], { ...flowsData[0], id: 'legacy-only' }]);
  });

  it('marks invalid disk flows failed rather than using a valid stale cache', async () => {
    (global as unknown as { __flujo_flowsCache: unknown }).__flujo_flowsCache = flowsData;
    flowFiles.set('broken', { id: 'broken' });
    const response = await callBackup(['flows', 'models']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    expect(zip.file('storage/flows.json')).toBeNull();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string')).selectionResults.flows).toBe('failed');
  });

  it('fails closed when conversation storage cannot be authoritatively read', async () => {
    jest.requireMock('@/utils/storage/backend').listCollectionItemIds.mockRejectedValueOnce(new Error('private-path-secret'));
    const response = await callBackup(['chatHistory', 'models']);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('private-path-secret');
  });

  it('records invalid conversation snapshots as partial and still saves the remaining snapshots', async () => {
    conversationFiles.set('broken', { conversationId: '../unsafe' });
    const response = await callBackup(['chatHistory']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('storage/conversations/conversation-2.json')).not.toBeNull();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string')).selectionResults.chatHistory).toBe('failed');
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
  });

  it('refuses a failed selection plus absent data without pretending it is a usable partial backup', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.MODELS) throw new Error('secret');
      return null;
    });
    expect((await callBackup(['models', 'settings'])).status).toBe(500);
  });

  it('marks credential-only redacted values empty rather than completed without an entry', async () => {
    loadItemMock.mockResolvedValue('encrypted:secret-canary');
    const response = await callBackup(['models']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('storage/models.json')).toBeNull();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string')).selectionResults.models).toBe('empty');
  });

  it('continues after a conversation serialization failure and records partial history', async () => {
    conversationFiles.set('broken', { conversationId: 'broken', messages: [{ content: BigInt(1) }] });
    const response = await callBackup(['chatHistory']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('storage/conversations/conversation-2.json')).not.toBeNull();
    expect(zip.file('storage/conversations/broken.json')).toBeNull();
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string')).selectionResults.chatHistory).toBe('failed');
  });

  it('keeps ordinary flows and live-owner flows while excluding missing or deleted owners', async () => {
    for (const personaId of ['alive', 'missing', 'deleted']) {
      flowFiles.set(personaId, { ...flowsData[0], id: personaId, personaOwnership: { personaId, kind: 'core' } });
    }
    const response = await callBackup(['flows']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(JSON.parse(await zip.file('storage/flows.json')!.async('string')).map((flow: { id: string }) => flow.id)).toEqual(['flow-1', 'alive']);
  });

  it('says that interrupted legacy history is missing and saves the rest', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.CHAT_HISTORY) throw new Error('Backup storage item is empty');
      return modelsData;
    });
    const response = await callBackup(['chatHistory', 'models']);
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('storage/history.json')).toBeNull();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string'))).toMatchObject({
      selectionResults: { models: 'completed', chatHistory: 'failed' },
      leftOut: [{ selection: 'chatHistory', name: '', reason: 'unreadable' }],
    });
  });

  it('records unreadable legacy flows as failed while exporting healthy selections', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.FLOWS) throw new Error('Backup storage item is empty');
      return modelsData;
    });
    const response = await callBackup(['flows', 'models']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string')).selectionResults).toEqual({ flows: 'failed', models: 'completed' });
  });

  it('never reads or archives the key or raw server files even when explicitly selected', async () => {
    const response = await callBackup(['models', 'encryptionKey', 'mcpServersFolder']);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(loadItemMock).not.toHaveBeenCalledWith(StorageKey.ENCRYPTION_KEY, expect.anything());
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(Object.keys(zip.files).some(name => name.startsWith('mcp-servers/'))).toBe(false);
    expect(zip.file(`storage/${StorageKey.ENCRYPTION_KEY}.json`)).toBeNull();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string'))).toMatchObject({
      selections: ['models'], credentials: 'omitted',
    });
  });

  it('strips mixed plaintext/ciphertext credentials and unknown legacy env values without changing storage', async () => {
    const source = [{ id: 'model-1', ApiKey: 'plaintext-canary', baseUrl: 'https://user:password@host/?token=canary', nested: { value: 'encrypted_failed:canary' } }];
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.MODELS) return source;
      if (key === StorageKey.GLOBAL_ENV_VARS) return { UNMARKED: 'legacy-canary', SECRET: { value: 'encrypted:canary', metadata: { isSecret: true } } };
      if (key === StorageKey.MCP_SERVERS) return [{ name: 'server', transport: 'stdio', args: ['--password=arg-canary'], env: { X: 'env-canary' }, oauthTokens: { access_token: 'token-canary' }, headers: { Authorization: 'header-canary' } }];
      return null;
    });
    const response = await callBackup(['models', 'mcpServers', 'globalEnvVars']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const text = (await Promise.all(Object.values(zip.files).filter(file => !file.dir).map(file => file.async('string')))).join('');
    expect(text).not.toContain('canary');
    expect(JSON.parse(await zip.file('storage/models.json')!.async('string'))).toEqual([{ id: 'model-1', nested: {}, keyWasSet: true }]);
    expect(source[0].ApiKey).toBe('plaintext-canary');
    expect(saveItemMock).not.toHaveBeenCalled();
  });

  it('rejects an export consisting only of unsupported or credential-bearing selections', async () => {
    expect((await callBackup(['encryptionKey', 'mcpServersFolder', 'unknown'])).status).toBe(400);
    expect(loadItemMock).not.toHaveBeenCalled();
  });
  it('reads selections through the storage backend and zips them under storage/<key>.json', async () => {
    const response = await callBackup(['models', 'flows']);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/zip');

    // The route must go through the storage backend (db/), never raw storage/
    // files. Non-flow keys go through loadItem; flows go through the per-flow
    // collection (flowService.loadFlows -> listCollectionItems).
    expect(loadItemMock).toHaveBeenCalledWith(StorageKey.MODELS, null);

    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('backup-info.json')).toBeTruthy();
    expect(JSON.parse(await zip.file('backup-info.json')!.async('string'))).toMatchObject({
      workspace: 'default-workspace',
      workspaceLayoutVersion: 2,
    });

    const models = zip.file(`storage/${StorageKey.MODELS}.json`);
    const flows = zip.file(`storage/${StorageKey.FLOWS}.json`);
    expect(models).toBeTruthy();
    expect(flows).toBeTruthy();
    expect(JSON.parse(await models!.async('string'))).toEqual(modelsData);
    expect(JSON.parse(await flows!.async('string'))).toEqual(flowsData);
  });

  it('omits keys that have no stored data but still succeeds', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) =>
      key === StorageKey.MODELS ? modelsData : null
    );
    flowFiles.clear(); // no flows stored

    const response = await callBackup(['models', 'flows']);
    expect(response.status).toBe(200);

    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file(`storage/${StorageKey.MODELS}.json`)).toBeTruthy();
    expect(zip.file(`storage/${StorageKey.FLOWS}.json`)).toBeNull();
  });

  it('continues with other keys when one key fails to load (e.g. corrupt JSON)', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.MODELS) throw new Error('Failed to parse JSON');
      if (key === StorageKey.FLOWS) return flowsData;
      return null;
    });

    const response = await callBackup(['models', 'flows']);
    expect(response.status).toBe(200);

    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file(`storage/${StorageKey.MODELS}.json`)).toBeNull();
    expect(zip.file(`storage/${StorageKey.FLOWS}.json`)).toBeTruthy();
  });

  it('backs up modern conversations alongside legacy history', async () => {
    const legacyHistory = [{ id: 'legacy-chat' }];
    loadItemMock.mockImplementation(async (key: StorageKey) =>
      key === StorageKey.CHAT_HISTORY ? legacyHistory : null
    );

    const response = await callBackup(['chatHistory']);
    const zip = await JSZip.loadAsync(await response.arrayBuffer());

    expect(JSON.parse(await zip.file('storage/history.json')!.async('string'))).toEqual(legacyHistory);
    expect(JSON.parse(await zip.file('storage/conversations/conversation-1.json')!.async('string')))
      .toEqual(JSON.parse(JSON.stringify(conversationFiles.get('conversation-1'))));
    expect(zip.file('storage/conversations/conversation-2.json')).toBeTruthy();
  });

  it.each<readonly [string, object]>([
    ['attributed state', { personaAttribution: { personaId: 'persona_backup', activityId: 'activity_backup', behaviorRevisionId: 'revision_backup' } }],
    ...personaConversationMarkers,
  ])('leaves out chats of agents with memory and says so (%s)', async (_label, marker) => {
    conversationFiles.set('persona-conversation', { conversationId: 'persona-conversation', title: 'private title', messages: [], ...marker });
    const response = await callBackup(['chatHistory']);
    expect(response.headers.get('X-Flujo-Backup-Status')).toBe('complete');
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    expect(zip.file('storage/conversations/persona-conversation.json')).toBeNull();
    expect(zip.file('storage/conversations/conversation-1.json')).toBeTruthy();
    const info = await zip.file('backup-info.json')!.async('string');
    expect(JSON.parse(info).leftOut).toEqual([{ selection: 'chatHistory', name: '', reason: 'agent-memory', count: 1 }]);
    expect(info).not.toContain('private title');
  });

  it('rejects an empty selection list', async () => {
    expect((await callBackup([])).status).toBe(400);
    expect((await callBackup(undefined)).status).toBe(400);
  });
});

describe('backup → restore round-trip', () => {
  it('refuses to report success after a disk-full storage write', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('storage/models.json', JSON.stringify(modelsData));
    saveItemMock.mockRejectedValue(Object.assign(new Error('private-path/secret ENOSPC'), { code: 'ENOSPC' }));
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models']);
    expect(response.status).toBe(507);
    const result = await response.json();
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('free space') });
    expect(JSON.stringify(result)).not.toContain('private-path');
  });

  it('reports completed writes separately from failed selections', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('storage/models.json', JSON.stringify(modelsData));
    zip.file('storage/theme.json', JSON.stringify('dark'));
    saveItemMock.mockImplementation(async (key: StorageKey) => {
      if (key === StorageKey.THEME) throw new Error('write refused');
    });
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models', 'settings']);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: false, status: 'partial',
      selectionResults: { models: { restored: 1, failed: 0 }, settings: { restored: 0, failed: 1 } },
    });
  });

  it('reports rejected Flow saves and still restores the next valid Flow', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('storage/flows.json', JSON.stringify([
      { id: 'bad-flow', name: 'Bad', nodes: [], edges: [] },
      { id: 'good-flow', name: 'Good', nodes: [], edges: [] },
    ]));
    saveCollectionItemMock.mockImplementation(async (collection: string, id: string, value: unknown) => {
      if (id === 'bad-flow') throw new Error('write refused');
      flowFiles.set(id, value);
    });
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['flows']);
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', selectionResults: { flows: { restored: 1, failed: 1 } } });
    expect(flowFiles.has('good-flow')).toBe(true);
    expect(flowFiles.has('bad-flow')).toBe(false);
  });

  it('does not call a malformed selection or a metadata-only archive restored', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('storage/models.json', '{');
    const failed = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models']);
    expect((await failed.json()).success).toBe(false);
    const empty = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['settings']);
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ success: false, status: 'empty' });
    expect(saveItemMock).not.toHaveBeenCalled();
  });

  it('reports conversation write failures without hiding the successfully restored conversation', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    for (const conversationId of ['blocked-chat', 'good-chat']) {
      zip.file(`storage/conversations/${conversationId}.json`, JSON.stringify({ conversationId, messages: [] }));
    }
    saveCollectionItemMock.mockImplementation(async (_collection: string, id: string, value: unknown) => {
      if (id === 'blocked-chat') throw new Error('write refused');
      conversationFiles.set(id, value);
    });
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['chatHistory']);
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', selectionResults: { chatHistory: { restored: 1, failed: 1 } } });
    expect(conversationFiles.has('good-chat')).toBe(true);
  });

  it('never replaces a chat it cannot inspect', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('storage/models.json', JSON.stringify(modelsData));
    zip.file('storage/conversations/unreadable.json', JSON.stringify({ conversationId: 'unreadable', messages: [] }));
    loadCollectionItemMock.mockRejectedValue(new Error('unreadable destination'));
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models', 'chatHistory']);
    expect(await response.json()).toMatchObject({ status: 'partial', leftOut: [{ selection: 'chatHistory', name: 'unreadable', reason: 'unreadable' }] });
    expect(saveCollectionItemMock).not.toHaveBeenCalled();
  });

  it('keeps explicitly failed backup selections visible on restore', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selectionResults: { models: 'failed', settings: 'completed' } }));
    zip.file('storage/theme.json', JSON.stringify('dark'));
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models', 'settings']);
    expect(await response.json()).toMatchObject({ success: false, status: 'partial', selectionResults: { models: { restored: 0, failed: 1 }, settings: { restored: 1, failed: 0 } } });
  });

  it('never promotes a produced partial archive to a complete restore', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) =>
      key === StorageKey.CHAT_HISTORY ? [{ id: 'legacy-chat' }] : null);
    conversationFiles.set('invalid-record', { conversationId: 'different-id', messages: [] });
    const backup = await callBackup(['chatHistory']);
    expect(backup.headers.get('X-Flujo-Backup-Status')).toBe('partial');
    const buffer = await backup.arrayBuffer();
    expect((await JSZip.loadAsync(buffer)).file('storage/history.json')).not.toBeNull();
    const response = await callRestore(buffer, ['chatHistory']);
    expect(await response.json()).toMatchObject({
      success: false, status: 'partial', selectionResults: { chatHistory: { restored: 3, failed: 1 } },
    });
  });

  it.each([0, 1])('propagates folder failures with %i successful file writes', async restored => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0' }));
    zip.file('mcp-servers/file.json', '{}');
    restoreFolderMock.mockImplementation(
      async (_zip: JSZip, _prefix: string, _target: string, _boundary: string,
        onSkip?: (entry: string, reason: string) => void, options?: { onRestored?: (entry: string) => void }) => {
        if (restored) options?.onRestored?.('mcp-servers/good.json');
        onSkip?.('mcp-servers/blocked.json', 'write refused');
      },
    );
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['mcpServersFolder']);
    expect(response.status).toBe(restored ? 200 : 500);
    expect(await response.json()).toMatchObject({
      success: false, status: restored ? 'partial' : 'failed',
      selectionResults: { mcpServersFolder: { restored, failed: 1 } },
    });
  });

  it('leaves program files alone and says why when this person may not start programs on the server', async () => {
    mayStartHostProgramMock.mockResolvedValue(false);
    loadItemMock.mockResolvedValue({});
    const zip = new JSZip();
    zip.file('backup-info.json', '{}');
    zip.file('mcp-servers/tool/index.js', 'x');
    zip.file(`storage/${StorageKey.MCP_SERVERS}.json`, JSON.stringify({ notes: { transport: 'streamable', serverUrl: 'https://notes.example/mcp' } }));
    const archive = await zip.generateAsync({ type: 'arraybuffer' });

    const folderOnly = await callRestore(archive, ['mcpServersFolder']);
    expect(folderOnly.status).toBe(403);
    expect(await folderOnly.json()).toMatchObject({ status: 'failed', code: 'HOST_ACCESS_REQUIRED' });
    const both = await callRestore(archive, ['mcpServers', 'mcpServersFolder']);
    expect(both.status).toBe(200);
    expect(await both.json()).toMatchObject({ status: 'partial', code: 'HOST_ACCESS_REQUIRED', selectionResults: {
      mcpServers: { restored: 1, failed: 0 }, mcpServersFolder: { restored: 0, failed: 1 },
    } });
    expect(restoreFolderMock).not.toHaveBeenCalled();
  });

  it('restores the produced zip through saveItem with the original data', async () => {
    const backupResponse = await callBackup(['models', 'flows']);
    expect(backupResponse.status).toBe(200);
    const zipBuffer = await backupResponse.arrayBuffer();

    const restoreResponse = await callRestore(zipBuffer, ['models', 'flows']);
    expect(restoreResponse.status).toBe(200);
    expect(await restoreResponse.json()).toMatchObject({ success: true, status: 'complete' });

    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.MODELS, modelsBack);
    // Flows are restored one-file-per-flow via flowService.saveFlow, which
    // stamps createdAt (preserved) / updatedAt (refreshed to now) authoritatively
    // (#108), so assert on content and the preserved createdAt rather than exact
    // equality with the fixture's updatedAt.
    expect(saveCollectionItemMock).toHaveBeenCalledWith(
      StorageKey.FLOWS,
      'flow-1',
      expect.objectContaining({ id: 'flow-1', name: 'Test Flow', nodes: [], edges: [], createdAt: 1000 }),
    );
  });

  it('keeps every stored variable value when restoring an export, which carries names only', async () => {
    const stored = {
      LABEL: { value: 'kept label', metadata: { isSecret: false } },
      API_KEY: { value: 'encrypted:kept', metadata: { isSecret: true } },
      ADDED_LATER: { value: 'not in the backup', metadata: { isSecret: false } },
    };
    loadItemMock.mockImplementation(async (key: StorageKey, fallback: unknown) =>
      key === StorageKey.GLOBAL_ENV_VARS ? { LABEL: stored.LABEL, API_KEY: stored.API_KEY, REMOVED_SINCE: { value: 'x', metadata: { isSecret: false } } } : fallback);
    const backupResponse = await callBackup(['globalEnvVars']);
    const archive = await JSZip.loadAsync(await backupResponse.arrayBuffer());
    expect(JSON.parse(await archive.file('storage/global_env_vars.json')!.async('string'))).toEqual({
      LABEL: { value: '', metadata: { isSecret: true } },
      API_KEY: { value: '', metadata: { isSecret: true } },
      REMOVED_SINCE: { value: '', metadata: { isSecret: true } },
    });

    loadItemMock.mockImplementation(async (key: StorageKey, fallback: unknown) => key === StorageKey.GLOBAL_ENV_VARS ? stored : fallback);
    const restoreResponse = await callRestore(await archive.generateAsync({ type: 'arraybuffer' }), ['globalEnvVars']);
    expect(await restoreResponse.json()).toMatchObject({ success: true, status: 'complete' });
    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.GLOBAL_ENV_VARS, {
      ...stored,
      REMOVED_SINCE: { value: '', metadata: { isSecret: true } },
    });
  });

  it('restores variable values from older archives that still carried them, without touching the prototype', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey, fallback: unknown) =>
      key === StorageKey.GLOBAL_ENV_VARS ? { LABEL: { value: 'current', metadata: { isSecret: false } } } : fallback);
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['globalEnvVars'] }));
    zip.file('storage/global_env_vars.json', '{"LABEL":{"value":"from the old archive","metadata":{"isSecret":false}},"__proto__":{"value":"x"}}');
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['globalEnvVars']);
    expect(response.status).toBe(200);
    const [, saved] = saveItemMock.mock.calls.find(([key]) => key === StorageKey.GLOBAL_ENV_VARS)!;
    expect(saved.LABEL).toEqual({ value: 'from the old archive', metadata: { isSecret: false } });
    expect(Object.getPrototypeOf(saved)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(saved, '__proto__')?.value).toEqual({ value: 'x' });
  });

  it('restores modern and legacy conversations independently and skips unsafe entries', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['chatHistory'] }));
    zip.file('storage/history.json', JSON.stringify([{ id: 'legacy-chat' }]));
    zip.file('storage/conversations/good-id.json', JSON.stringify({ conversationId: 'good-id', messages: [] }));
    zip.file('storage/conversations/mismatch.json', JSON.stringify({ conversationId: 'other-id' }));
    zip.file('storage/conversations/nested/bad.json', JSON.stringify({ conversationId: 'bad' }));
    zip.file('storage/conversations/malformed.json', '{');

    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['chatHistory']);
    expect(response.status).toBe(200);
    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.CHAT_HISTORY, [{ id: 'legacy-chat' }]);
    expect(saveCollectionItemMock).toHaveBeenCalledTimes(1);
    expect(saveCollectionItemMock).toHaveBeenCalledWith(
      'conversations',
      'good-id',
      { conversationId: 'good-id', messages: [] },
    );
  });

  it('says that a backup of a newer FLUJO needs an update', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '2.0' }));
    zip.file('storage/models.json', JSON.stringify(modelsData));
    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models']);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('Update FLUJO');
    expect(saveItemMock).not.toHaveBeenCalled();
  });

  it('skips keys missing from the zip without failing the restore', async () => {
    loadItemMock.mockImplementation(async (key: StorageKey) =>
      key === StorageKey.MODELS ? modelsData : null
    );
    const backupResponse = await callBackup(['models']);
    const zipBuffer = await backupResponse.arrayBuffer();

    const restoreResponse = await callRestore(zipBuffer, ['models', 'flows']);
    expect(restoreResponse.status).toBe(200);

    expect(saveItemMock).toHaveBeenCalledTimes(1);
    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.MODELS, modelsBack);
  });

  it('refuses the damaged backups the checks of the installed app send, and changes nothing', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['models'] }));
    zip.file('storage/models.json', JSON.stringify([{ id: 'imported-model' }]));
    const damaged = await invalidSyntheticStateArchives(await zip.generateAsync({ type: 'nodebuffer' }), JSZip);

    for (const { bytes } of damaged) {
      expect((await callRestore(Uint8Array.from(bytes).buffer, ['models'])).status).toBe(400);
    }
    expect(damaged).toHaveLength(2);
    expect(saveItemMock).not.toHaveBeenCalled();
  });

  it('restores the whole backup, and a chat with an agent that is gone only to read', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['models', 'chatHistory'] }));
    zip.file('storage/models.json', JSON.stringify([{ id: 'imported-model' }]));
    zip.file('storage/conversations/persona-later.json', JSON.stringify({
      conversationId: 'persona-later',
      status: 'running',
      messages: [{ role: 'user', content: 'Answer the mail' }],
      codexSessions: { node: { threadId: 'must-not-resume' } },
      personaTargetId: 'persona_restore',
      personaAttribution: {
        personaId: 'persona_restore',
        activityId: 'activity_restore',
        behaviorRevisionId: 'revision_restore',
      },
    }));

    const response = await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['models', 'chatHistory']);
    expect(await response.json()).toMatchObject({ success: true, selectionResults: { chatHistory: { restored: 1, failed: 0 } } });
    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.MODELS, [{ id: 'imported-model', ApiKey: '' }, ...modelsData]);
    const chat = conversationFiles.get('persona-later');
    expect(chat).toMatchObject({ status: 'error', personaArchived: true, messages: [{ role: 'user', content: 'Answer the mail' }] });
    for (const field of ['personaTargetId', 'personaAttribution', 'codexSessions']) expect(chat).not.toHaveProperty(field);
  });

  it.each(personaConversationMarkers)('gives an imported %s no authority', async (_label, marker) => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['chatHistory'] }));
    zip.file('storage/conversations/persona-state.json', JSON.stringify({ conversationId: 'persona-state', messages: [], ...marker }));
    zip.file('storage/history.json', JSON.stringify([{ id: 'older', messages: [], ...marker }]));

    expect((await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['chatHistory'])).status).toBe(200);
    const [, history] = saveItemMock.mock.calls.find(([key]) => key === StorageKey.CHAT_HISTORY)!;
    for (const chat of [conversationFiles.get('persona-state'), history[0]]) {
      if ('memoryAgents' in marker) {
        expect(chat).toMatchObject({ flowId: 'quick-chat', memoryAgents: [''] });
        expect(chat).not.toHaveProperty('personaArchived');
      } else expect(chat).toMatchObject({ personaArchived: true });
      expect(chat).not.toHaveProperty('personaTargetId');
      expect(chat).not.toHaveProperty('personaInstructionContext');
    }
  });

  it('brings a chat back without the agent with memory that was to answer next', async () => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['chatHistory'] }));
    zip.file('storage/conversations/soon.json', JSON.stringify({
      conversationId: 'soon', messages: [], status: 'completed', flowId: 'quick-chat', nextSetup: { fields: { personaTargetId: 'persona_next' } },
    }));
    expect((await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['chatHistory'])).status).toBe(200);
    expect(conversationFiles.get('soon')).toEqual({ conversationId: 'soon', messages: [], status: 'completed', flowId: 'quick-chat' });
  });

  it('leaves a chat with an agent that is still there as it is', async () => {
    const live = { conversationId: 'live', messages: [{ role: 'assistant', content: 'newest' }], personaTargetId: 'alive' };
    conversationFiles.set('live', live);
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['chatHistory'] }));
    zip.file('storage/conversations/live.json', JSON.stringify({ ...live, messages: [] }));
    const before = conversationFiles.size;
    expect((await callRestore(await zip.generateAsync({ type: 'arraybuffer' }), ['chatHistory'])).status).toBe(200);
    expect(conversationFiles.get('live')).toEqual(live);
    expect(conversationFiles.size).toBe(before);
  });

  const zipWithChat = async (chat: { conversationId: string; title: string; messages: [] }) => {
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['chatHistory'] }));
    zip.file(`storage/conversations/${chat.conversationId}.json`, JSON.stringify(chat));
    return zip.generateAsync({ type: 'arraybuffer' });
  };

  it('replaces a chat that is open in memory too, so nobody sees or saves its newer text again', async () => {
    getConversationStates().set('open-chat', { conversationId: 'open-chat', title: 'Renamed after the backup', messages: [] } as unknown as SharedState);

    expect((await callRestore(await zipWithChat({ conversationId: 'open-chat', title: 'As it was', messages: [] }), ['chatHistory'])).status).toBe(200);
    expect(getConversationStates().has('open-chat')).toBe(false);
    expect(conversationFiles.get('open-chat')).toMatchObject({ title: 'As it was' });
  });

  it('answers a message sent during the restore in the restored chat, and never saves the older one over it', async () => {
    const order: string[] = [];
    let answering: Promise<void> | undefined;
    saveCollectionItemMock.mockImplementation(async (_collection: string, id: string, value: unknown) => {
      conversationFiles.set(id, value);
      if (id === 'asked-meanwhile') order.push((value as { title: string }).title);
    });
    loadRestoredChatMock.mockImplementationOnce(() => {
      answering = outsideConversationExecutionLock(() => withConversationExecutionLock('asked-meanwhile', async () => {
        order.push(`answer sees ${(conversationFiles.get('asked-meanwhile') as { title: string } | undefined)?.title}`);
      }));
    });

    expect((await callRestore(await zipWithChat({ conversationId: 'asked-meanwhile', title: 'As it was', messages: [] }), ['chatHistory'])).status).toBe(200);
    await answering;
    expect(order).toEqual(['As it was', 'answer sees As it was']);
  });

  it('restores a chat beside one that is being answered', async () => {
    const working = { conversationId: 'working-chat', title: 'Working', messages: [], status: 'running' };
    conversationFiles.set('working-chat', working);
    getConversationStates().set('working-chat', working as unknown as SharedState);
    try {
      let answered!: () => void;
      const answering = withConversationExecutionLock('working-chat', () => new Promise<void>(resolve => { answered = resolve; }));
      const before = new Set(conversationFiles.keys());
      expect((await callRestore(await zipWithChat({ conversationId: 'working-chat', title: 'As it was', messages: [] }), ['chatHistory'])).status).toBe(200);
      expect(getConversationStates().get('working-chat')).toBe(working);
      expect(conversationFiles.get('working-chat')).toBe(working);
      const added = [...conversationFiles.entries()].filter(([id]) => !before.has(id));
      expect(added).toEqual([[expect.any(String), expect.objectContaining({ title: 'As it was' })]]);
      answered();
      await answering;
    } finally {
      getConversationStates().delete('working-chat');
    }
  });

  it('restores a chat beside a Persona conversation that has the same id', async () => {
    conversationFiles.set('protected-persona', {
      conversationId: 'protected-persona',
      messages: [{ role: 'assistant', content: 'authoritative' }],
      personaAttribution: {
        personaId: 'persona_existing',
        activityId: 'activity_existing',
        behaviorRevisionId: 'revision_existing',
      },
    });
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['models', 'chatHistory'] }));
    zip.file('storage/models.json', JSON.stringify([{ id: 'restored-model' }]));
    zip.file('storage/conversations/protected-persona.json', JSON.stringify({
      conversationId: 'protected-persona',
      messages: [{ role: 'user', content: 'overwrite attempt' }],
    }));
    zip.file('storage/history.json', JSON.stringify([{ id: 'protected-persona', title: 'Older entry' }]));

    const before = new Set(conversationFiles.keys());
    const response = await callRestore(
      await zip.generateAsync({ type: 'arraybuffer' }),
      ['models', 'chatHistory'],
    );
    expect(response.status).toBe(200);
    expect(conversationFiles.get('protected-persona')).toMatchObject({
      personaAttribution: { personaId: 'persona_existing' },
    });
    const restored = [...conversationFiles.entries()].filter(([id]) => !before.has(id));
    expect(restored).toHaveLength(1);
    expect(restored[0][1]).toMatchObject({ conversationId: restored[0][0], messages: [{ content: 'overwrite attempt' }] });
    expect(saveItemMock).toHaveBeenCalledWith(StorageKey.CHAT_HISTORY, [{ id: restored[0][0], title: 'Older entry' }]);
  });

  it('restores legacy history entries beside a modern Persona conversation that has the same id', async () => {
    conversationFiles.set('protected-persona', {
      conversationId: 'protected-persona',
      messages: [{ role: 'assistant', content: 'authoritative' }],
      personaAttribution: {
        personaId: 'persona_existing',
        activityId: 'activity_existing',
        behaviorRevisionId: 'revision_existing',
      },
    });
    const zip = new JSZip();
    zip.file('backup-info.json', JSON.stringify({ version: '1.0', selections: ['models', 'chatHistory'] }));
    zip.file('storage/models.json', JSON.stringify([{ id: 'restored-model' }]));
    zip.file('storage/history.json', JSON.stringify([{
      id: 'protected-persona',
      messages: [{ role: 'user', content: 'legacy overwrite attempt' }],
    }]));

    const response = await callRestore(
      await zip.generateAsync({ type: 'arraybuffer' }),
      ['models', 'chatHistory'],
    );

    expect(response.status).toBe(200);
    const [, history] = saveItemMock.mock.calls.find(([key]) => key === StorageKey.CHAT_HISTORY)!;
    expect(history).toEqual([{ id: expect.any(String), messages: [{ role: 'user', content: 'legacy overwrite attempt' }] }]);
    expect(history[0].id).not.toBe('protected-persona');
    expect(saveCollectionItemMock).not.toHaveBeenCalled();
  });
});
