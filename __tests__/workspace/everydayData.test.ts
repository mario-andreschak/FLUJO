/**
 * What a person does on an ordinary day with backups, restores, and workspaces:
 * the page's own upload and workspace flows against the real FLUJO server,
 * real routes, real runs, real files, and restarts in between.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { BACKUP_PARTS } from '@/frontend/components/Settings/BackupParts';
import { uploadInParts } from '@/frontend/utils/uploadInParts';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { BackupJob } from '@/shared/types/backup';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let realFetch: typeof fetch;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

beforeAll(async () => {
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
});

afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  await flujo.close();
});

/** Runs browser-only helpers with a minimal window + localStorage, then cleans up. */
async function withBrowserEnv<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const host = globalThis as { window?: unknown; localStorage?: Storage };
  const hadWindow = 'window' in host;
  const hadStorage = 'localStorage' in host;
  const prevWindow = host.window;
  const prevStorage = host.localStorage;
  const mem = new Map<string, string>([['flujo.selectedWorkspace', workspace]]);
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size; },
  } as Storage;
  const win = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { search: `?workspace=${encodeURIComponent(workspace)}`, pathname: '/settings', href: `${flujo.address}/settings?workspace=${encodeURIComponent(workspace)}` },
  });
  host.window = win;
  host.localStorage = storage;
  try {
    return await work();
  } finally {
    if (!hadWindow) Reflect.deleteProperty(host, 'window');
    else host.window = prevWindow;
    if (!hadStorage) Reflect.deleteProperty(host, 'localStorage');
    else host.localStorage = prevStorage;
  }
}

async function apiJson<T>(workspace: string, route: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> {
  const res = await realFetch(withWorkspaceUrl(route, workspace), {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  return { status: res.status, body: parsed };
}

async function waitForBackupJob(
  workspace: string,
  id: string,
  predicate: (job: BackupJob) => boolean,
): Promise<BackupJob> {
  let found: BackupJob | undefined;
  await waitUntil(async () => {
    const { body } = await apiJson<{ backups: BackupJob[] }>(workspace, '/api/backups');
    found = body.backups.find(b => b.id === id);
    return found !== undefined && predicate(found);
  }, { timeoutMs: 30_000, waitingFor: `backup job ${id} in ${workspace}` });
  return found!;
}

async function makeWorkspace(title: string): Promise<string> {
  const res = await realFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { workspace: { name: string } };
  return data.workspace.name;
}

async function cleanupWorkspace(name: string): Promise<void> {
  await realFetch('/api/workspaces', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  await realFetch(`/api/workspaces/deleted/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

interface DataRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: DataRow[] = [
  {
    what: 'makes a backup with and without chats, previews and confirms a restore over changed data, survives a duplicate confirm/retry, and undoes the restore while keeping continued chats',
    state: 'backup uploaded in parts, restored over changed things, confirmed twice, undone, and restarted',
    run: async () => {
      const ws = await makeWorkspace(nextId('Backup Daily'));
      try {
        await withBrowserEnv(ws, async () => {
          // Seed workspace with models, shared values, settings, and two chats
          const addModelRes = await apiJson<Model>(ws, '/api/model', 'POST', {
            id: 'daily-ai',
            name: 'played',
            displayName: 'Daily AI',
            provider: 'openai',
            adapter: 'openai',
            baseUrl: (await apiJson<Model[]>('default-workspace', '/api/model')).body[0].baseUrl,
            ApiKey: 'secret-daily-key-12345',
          });
          expect(addModelRes.status).toBe(201);

          await apiJson(ws, '/api/env', 'POST', {
            action: 'setAll',
            variables: {
              PUBLIC_REGION: { value: 'eu-central', metadata: { isSecret: false } },
              PRIVATE_TOKEN: { value: 'sk-super-secret-token-9999', metadata: { isSecret: true } },
            },
          });

          const chatKeep = nextId('chat-keep');
          const chatContinue = nextId('chat-continue');
          for (const id of [chatKeep, chatContinue]) {
            await realFetch(withWorkspaceUrl(`/v1/chat/conversations/${id}/messages`, ws), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: `m-${id}`, text: `Original question in ${id}`, when: 'after', setup: realSetup }),
            }).catch(() => undefined);
          }

          // Also create a real chat via the backend conversation helper in this workspace so chatHistory has messages + files
          const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
          const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
          const defaultAgent = await flowService.getFlow('agent');
          await runWithWorkspace(ws, async () => {
            await flowService.saveFlow({
              ...defaultAgent!,
              nodes: defaultAgent!.nodes.map(n =>
                n.type === 'process' ? { ...n, data: { ...n.data, properties: { ...n.data.properties, boundModel: 'daily-ai' } } } : n,
              ),
            });
          });

          // Send real messages in ws
          const prevFetch = globalThis.fetch;
          globalThis.fetch = ((input: string, init?: RequestInit) => prevFetch(withWorkspaceUrl(input, ws), init)) as typeof fetch;
          try {
            await flujo.api().sendMessage(chatKeep, { clientId: 'k1', text: 'First saved chat', when: 'after', setup: realSetup });
            await flujo.api().sendMessage(chatContinue, { clientId: 'c1', text: 'Second saved chat', when: 'after', setup: realSetup });
            await flujo.rest();
          } finally {
            globalThis.fetch = prevFetch;
          }

          // 1) Make a backup WITHOUT chats and verify no chats or secrets are inside
          const withoutChats = BACKUP_PARTS.map(p => p.key).filter(k => k !== 'chatHistory');
          const jobNoChats = (await apiJson<{ backup: BackupJob }>(ws, '/api/backups', 'POST', { selections: withoutChats })).body.backup;
          const doneNoChats = await waitForBackupJob(ws, jobNoChats.id, j => j.state === 'finished' || j.state === 'failed');
          expect(doneNoChats.state).toBe('finished');
          const bytesNoChats = Buffer.from(await (await realFetch(withWorkspaceUrl(`/api/backups/${doneNoChats.id}/file`, ws))).arrayBuffer());
          const zipNoChats = await JSZip.loadAsync(bytesNoChats);
          expect(Object.keys(zipNoChats.files).some(name => name.startsWith('storage/conversations/'))).toBe(false);
          const allNoChatsText = await Promise.all(
            Object.values(zipNoChats.files).filter(f => !f.dir).map(f => f.async('string')),
          );
          expect(allNoChatsText.join('\n')).not.toMatch(/secret-daily-key-12345|sk-super-secret-token-9999|encrypted:/);

          // 2) Make a full backup WITH chats
          const allSelections = BACKUP_PARTS.map(p => p.key);
          const jobFull = (await apiJson<{ backup: BackupJob }>(ws, '/api/backups', 'POST', { selections: allSelections })).body.backup;
          const doneFull = await waitForBackupJob(ws, jobFull.id, j => j.state === 'finished' || j.state === 'failed');
          expect(doneFull.state).toBe('finished');
          const fullBytes = Buffer.from(await (await realFetch(withWorkspaceUrl(`/api/backups/${doneFull.id}/file`, ws))).arrayBuffer());

          // Mutate data in the workspace after the backup was taken
          await apiJson(ws, '/api/model/daily-ai', 'PATCH', { displayName: 'Changed After Backup' });
          await apiJson(ws, '/api/env', 'POST', {
            action: 'setAll',
            variables: { PUBLIC_REGION: { value: 'us-west', metadata: { isSecret: false } } },
          });

          // Upload the backup in parts just as RestoreBackupSettings -> restoreFile does
          const uploadId = randomUUID();
          const fileBlob = new File([fullBytes], 'full-backup.zip', { type: 'application/zip' });
          await uploadInParts(fileBlob, `&workspace=${encodeURIComponent(ws)}`, { id: uploadId });

          // Start restore with look: true (preview)
          const restoreStart = (await apiJson<{ backup: BackupJob }>(ws, '/api/backups', 'POST', {
            selections: allSelections,
            from: { uploadId, fileName: 'full-backup.zip' },
            look: true,
          })).body.backup;
          const inReview = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'review' || j.state === 'failed');
          expect(inReview.state).toBe('review');
          expect(inReview.preview?.parts.some(p => p.selection === 'models' && p.replaced === 1)).toBe(true);

          // Nothing changed before confirmation
          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Changed After Backup');

          // Confirm the restore
          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { confirmed: true });
          const restored = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'finished' || j.state === 'failed');
          expect(restored.state).toBe('finished');
          expect(restored.restore?.status).toBe('complete');
          expect(restored.undoUntil).toBeGreaterThan(Date.now());
          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Daily AI');

          // A duplicate confirm or retry request on an already-finished restore must NOT wipe or fail the finished job!
          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { confirmed: true });
          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', {});
          const stillFinished = await waitForBackupJob(ws, restoreStart.id, j => j.state !== 'running' && j.state !== 'waiting');
          expect(stillFinished.state).toBe('finished');
          expect(stillFinished.restore?.status).toBe('complete');
          expect(stillFinished.undoUntil).toBeGreaterThan(Date.now());

          // Continue one chat after the restore, then restart FLUJO and Undo the restore:
          // the continued chat stays, while changed models and values go back to how they were before the restore!
          globalThis.fetch = ((input: string, init?: RequestInit) => prevFetch(withWorkspaceUrl(input, ws), init)) as typeof fetch;
          try {
            await flujo.api().sendMessage(chatContinue, { clientId: 'c2', text: 'New work after restore', when: 'after', setup: realSetup });
            await flujo.rest();
          } finally {
            globalThis.fetch = prevFetch;
          }

          await flujo.restart();

          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { undo: true });
          const undone = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'finished' && j.undone !== undefined);
          expect(undone.undone).toEqual({ kept: 1 });
          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Changed After Backup');
          const envAfterUndo = (await apiJson<{ variables: Record<string, { value: string }> }>(ws, '/api/env?includeSecrets=false')).body.variables;
          expect(envAfterUndo.PUBLIC_REGION.value).toBe('us-west');

          globalThis.fetch = ((input: string, init?: RequestInit) => prevFetch(withWorkspaceUrl(input, ws), init)) as typeof fetch;
          try {
            const continuedSnap = await flujo.api().openChat(chatContinue, {});
            expect(continuedSnap.messages.some(m => String(m.content).includes('New work after restore'))).toBe(true);
          } finally {
            globalThis.fetch = prevFetch;
          }
        });
      } finally {
        await cleanupWorkspace(ws).catch(() => undefined);
        // Clean up any leftover temp directory inside workspaces if needed
        await fs.rm(path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', ws), { recursive: true, force: true }).catch(() => undefined);
      }
    },
  },
];

describe('everyday work with backups, restores, and workspaces', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
