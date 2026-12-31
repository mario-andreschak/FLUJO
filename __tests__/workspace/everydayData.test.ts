/**
 * What a person does on an ordinary day with backups, restores, and workspaces:
 * the page's own upload and workspace flows against the real FLUJO server,
 * real routes, real runs, real files, and restarts in between.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { BACKUP_PARTS } from '@/frontend/components/Settings/BackupParts';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import {
  draftOf as automationDraftOf,
  inputOf as automationInputOf,
  newStart,
} from '@/frontend/components/automations/form/automationDraft';
import { flowService } from '@/frontend/services/flow';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { uploadInParts } from '@/frontend/utils/uploadInParts';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { BackupJob } from '@/shared/types/backup';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import type { TrashEntry } from '@/shared/types/trash';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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

async function withWorkspaceFetch<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const prev = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) => prev(withWorkspaceUrl(input, workspace), init)) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = prev;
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
  }, { waitingFor: `backup job ${id} in ${workspace}` });
  return found!;
}

async function uploadAndRestore(
  workspace: string,
  bytes: Uint8Array,
  selections: readonly string[],
  fileName = 'backup.zip',
): Promise<BackupJob> {
  const uploadId = randomUUID();
  const fileBlob = new File([new Uint8Array(bytes)], fileName, { type: 'application/zip' });
  await uploadInParts(fileBlob, `&workspace=${encodeURIComponent(workspace)}`, { id: uploadId });
  const started = (await apiJson<{ backup: BackupJob }>(workspace, '/api/backups', 'POST', {
    selections,
    from: { uploadId, fileName },
    look: true,
  })).body.backup;
  const reviewed = await waitForBackupJob(workspace, started.id, j => j.state === 'review' || j.state === 'failed');
  if (reviewed.state === 'failed') return reviewed;
  await apiJson(workspace, `/api/backups/${started.id}`, 'POST', { confirmed: true });
  return waitForBackupJob(workspace, started.id, j => j.state === 'finished' || j.state === 'failed');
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
  }).catch(() => undefined);
  await realFetch(`/api/workspaces/deleted/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
  await fs.rm(path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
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
          const playedBaseUrl = (await apiJson<Model[]>('default-workspace', '/api/model')).body[0].baseUrl;
          const addModelRes = await apiJson<Model>(ws, '/api/model', 'POST', {
            id: 'daily-ai',
            name: 'played',
            displayName: 'Daily AI',
            provider: 'openai',
            adapter: 'openai',
            baseUrl: playedBaseUrl,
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

          const chatKeep = nextId('chat-keep');
          const chatContinue = nextId('chat-continue');
          await withWorkspaceFetch(ws, async () => {
            await flujo.api().sendMessage(chatKeep, { clientId: 'k1', text: 'First saved chat', when: 'after', setup: realSetup });
            await flujo.api().sendMessage(chatContinue, { clientId: 'c1', text: 'Second saved chat', when: 'after', setup: realSetup });
            await flujo.rest();
          });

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

          const allSelections = BACKUP_PARTS.map(p => p.key);
          const jobFull = (await apiJson<{ backup: BackupJob }>(ws, '/api/backups', 'POST', { selections: allSelections })).body.backup;
          const doneFull = await waitForBackupJob(ws, jobFull.id, j => j.state === 'finished' || j.state === 'failed');
          expect(doneFull.state).toBe('finished');
          const fullBytes = Buffer.from(await (await realFetch(withWorkspaceUrl(`/api/backups/${doneFull.id}/file`, ws))).arrayBuffer());

          await apiJson(ws, '/api/model/daily-ai', 'PATCH', { displayName: 'Changed After Backup' });
          await apiJson(ws, '/api/env', 'POST', {
            action: 'setAll',
            variables: { PUBLIC_REGION: { value: 'us-west', metadata: { isSecret: false } } },
          });

          const uploadId = randomUUID();
          const fileBlob = new File([fullBytes], 'full-backup.zip', { type: 'application/zip' });
          await uploadInParts(fileBlob, `&workspace=${encodeURIComponent(ws)}`, { id: uploadId });

          const restoreStart = (await apiJson<{ backup: BackupJob }>(ws, '/api/backups', 'POST', {
            selections: allSelections,
            from: { uploadId, fileName: 'full-backup.zip' },
            look: true,
          })).body.backup;
          const inReview = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'review' || j.state === 'failed');
          expect(inReview.state).toBe('review');
          expect(inReview.preview?.parts.some(p => p.selection === 'models' && p.replaced === 1)).toBe(true);

          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Changed After Backup');

          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { confirmed: true });
          const restored = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'finished' || j.state === 'failed');
          expect(restored.state).toBe('finished');
          expect(restored.restore?.status).toBe('complete');
          expect(restored.undoUntil).toBeGreaterThan(Date.now());
          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Daily AI');

          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { confirmed: true });
          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', {});
          const stillFinished = await waitForBackupJob(ws, restoreStart.id, j => j.state !== 'running' && j.state !== 'waiting');
          expect(stillFinished.state).toBe('finished');
          expect(stillFinished.restore?.status).toBe('complete');
          expect(stillFinished.undoUntil).toBeGreaterThan(Date.now());

          await withWorkspaceFetch(ws, async () => {
            await flujo.api().sendMessage(chatContinue, { clientId: 'c2', text: 'New work after restore', when: 'after', setup: realSetup });
            await flujo.rest();
          });

          await flujo.restart();

          await apiJson(ws, `/api/backups/${restoreStart.id}`, 'POST', { undo: true });
          const undone = await waitForBackupJob(ws, restoreStart.id, j => j.state === 'finished' && j.undone !== undefined);
          expect(undone.undone).toEqual({ kept: 1 });
          expect((await apiJson<Model>(ws, '/api/model/daily-ai')).body.displayName).toBe('Changed After Backup');
          const envAfterUndo = (await apiJson<{ variables: Record<string, { value: string }> }>(ws, '/api/env?includeSecrets=false')).body.variables;
          expect(envAfterUndo.PUBLIC_REGION.value).toBe('us-west');

          await withWorkspaceFetch(ws, async () => {
            const continuedSnap = await flujo.api().openChat(chatContinue, {});
            expect(continuedSnap.messages.some(m => String(m.content).includes('New work after restore'))).toBe(true);
          });
        });
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'brings a backup back into an empty FLUJO workspace, restores a second time without duplicates, and copies a workspace with its keys',
    state: 'restore into empty workspace, idempotent second restore, dormant webhook automation with fresh token, and sealed credential transfer with keys across restart',
    run: async () => {
      const sourceWs = await makeWorkspace(nextId('Source Full'));
      const emptyWs = await makeWorkspace(nextId('Empty Target'));
      let copiedWs = '';
      try {
        const playedBaseUrl = (await apiJson<Model[]>('default-workspace', '/api/model')).body[0].baseUrl;

        await withBrowserEnv(sourceWs, async () => {
          await apiJson(sourceWs, '/api/init');
          const localRes = await apiJson<Model>(sourceWs, '/api/model', 'POST', {
            id: 'local-computer-ai',
            name: 'played',
            displayName: 'Local Computer AI',
            provider: 'ollama',
            adapter: 'openai',
            baseUrl: playedBaseUrl,
            ApiKey: '',
          });
          expect(localRes.status).toBe(201);

          const cloudRes = await apiJson<Model>(sourceWs, '/api/model', 'POST', {
            id: 'cloud-router-ai',
            name: 'openai/gpt-5',
            displayName: 'Cloud Router AI',
            provider: 'openrouter',
            adapter: 'openai',
            baseUrl: 'https://openrouter.ai/api/v1',
            ApiKey: 'sk-cloud-router-secret',
          });
          expect(cloudRes.status).toBe(201);

          await apiJson(sourceWs, '/api/env', 'POST', {
            action: 'setAll',
            variables: {
              SHARED_WEBHOOK_SECRET: { value: 'whsec-998877', metadata: { isSecret: true } },
            },
          });

          const agent = newAgent('Portable Writer', {
            name: 'Write',
            model: localRes.body,
            instructions: 'Write clearly.',
          });
          const webhookStart = { ...newStart('webhook'), type: 'webhook' as const, token: 'original-webhook-token-123456' };
          const autoInput = automationInputOf(
            {
              ...automationDraftOf(),
              flowId: agent.id,
              prompt: 'Handle incoming webhook',
              trigger: webhookStart,
            },
            'Incoming Webhook Job',
          );
          await withWorkspaceFetch(sourceWs, async () => {
            expect((await flowService.addFlow(agent)).success).toBe(true);
            expect((await plannedExecutionsService.create(autoInput)).success).toBe(true);
          });

          const portableChat = nextId('portable-chat');
          const aiChatSetup: ChatSetup = {
            answerer: { kind: 'ai', id: 'local-computer-ai', name: 'Local Computer AI' },
            apps: [],
            level: 'never',
          };
          await withWorkspaceFetch(sourceWs, async () => {
            await flujo.api().sendMessage(portableChat, {
              clientId: 'p1',
              text: 'Message carried into empty FLUJO',
              when: 'after',
              setup: aiChatSetup,
            });
            await flujo.rest();
          });

          const allSelections = BACKUP_PARTS.map(p => p.key);
          const backupJob = (await apiJson<{ backup: BackupJob }>(sourceWs, '/api/backups', 'POST', { selections: allSelections })).body.backup;
          const finishedBackup = await waitForBackupJob(sourceWs, backupJob.id, j => j.state === 'finished' || j.state === 'failed');
          expect(finishedBackup.state).toBe('finished');
          const archiveBytes = new Uint8Array(
            await (await realFetch(withWorkspaceUrl(`/api/backups/${finishedBackup.id}/file`, sourceWs))).arrayBuffer(),
          );

          const transferPassphrase = 'transfer-envelope-passphrase-2026!';
          const localCopyPassphrase = 'copied-workspace-local-pass-2026!';
          const transferRes = await realFetch(withWorkspaceUrl('/api/credential-transfer', sourceWs), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipientPassphrase: transferPassphrase, confirmCredentialTransfer: true }),
          });
          expect(transferRes.status).toBe(200);
          const transferEnvelope = Buffer.from(await transferRes.arrayBuffer());

          await apiJson(emptyWs, '/api/init');
          const firstRestore = await withBrowserEnv(emptyWs, () =>
            uploadAndRestore(emptyWs, archiveBytes, allSelections, 'into-empty.zip'),
          );
          expect(firstRestore.state).toBe('finished');
          expect(firstRestore.restore?.status).toBe('complete');

          const neededNames = (firstRestore.restore?.stillNeeded ?? []).map(n => `${n.selection}:${n.name}:${n.what}`);
          expect(neededNames).toContain('models:Cloud Router AI:key');
          expect(neededNames).toContain('globalEnvVars:SHARED_WEBHOOK_SECRET:key');
          expect(neededNames.some(entry => entry.includes('Local Computer AI'))).toBe(false);

          const restoredAutos = (await apiJson<{ executions: Array<{ execution: PlannedExecution; status: string }> }>(
            emptyWs,
            '/api/planned-executions',
          )).body.executions;
          const webhookAuto = restoredAutos.find(e => e.execution.name === 'Incoming Webhook Job')!;
          expect(webhookAuto).toBeDefined();
          expect(webhookAuto.execution.enabled).toBe(false);
          expect(webhookAuto.execution.trigger.type === 'webhook' && webhookAuto.execution.trigger.token).not.toBe(
            'original-webhook-token-123456',
          );

          await withWorkspaceFetch(emptyWs, async () => {
            const openedPortable = await flujo.api().openChat(portableChat, {});
            expect(openedPortable.messages.some(m => String(m.content).includes('Message carried into empty FLUJO'))).toBe(true);

            const builtInChat = nextId('empty-builtin-chat');
            await flujo.api().sendMessage(builtInChat, {
              clientId: 'eb-1',
              text: 'Ask built-in agent in restored empty workspace',
              when: 'after',
              setup: { answerer: { kind: 'agent', id: DEFAULT_FLUJO_AGENT_ID, name: 'FLUJO' }, apps: [], level: 'never' },
            });
            await flujo.rest();
            const builtInSnap = await flujo.api().openChat(builtInChat, {});
            expect(builtInSnap.messages.some(m => m.role === 'assistant' && String(m.content).includes('Done.'))).toBe(true);
          });

          const modelsCount1 = (await apiJson<Model[]>(emptyWs, '/api/model')).body.length;
          const autosCount1 = restoredAutos.length;
          const secondRestore = await withBrowserEnv(emptyWs, () =>
            uploadAndRestore(emptyWs, archiveBytes, allSelections, 'into-empty-again.zip'),
          );
          expect(secondRestore.state).toBe('finished');
          expect((await apiJson<Model[]>(emptyWs, '/api/model')).body.length).toBe(modelsCount1);
          expect((await apiJson<{ executions: unknown[] }>(emptyWs, '/api/planned-executions')).body.executions.length).toBe(autosCount1);

          const targetCopyName = `copied-ws-${seq}`;
          const form = new FormData();
          form.set('file', new File([transferEnvelope], 'flujo-credentials.flujo-transfer'));
          form.set('recipientPassphrase', transferPassphrase);
          form.set('localPassphrase', localCopyPassphrase);
          form.set('workspace', targetCopyName);
          form.set('confirmCredentialTransfer', 'true');
          const copyRes = await realFetch(withWorkspaceUrl('/api/credential-transfer/restore', sourceWs), {
            method: 'POST',
            body: form,
          });
          expect(copyRes.status).toBe(200);
          copiedWs = ((await copyRes.json()) as { workspace: string }).workspace;

          const authCopy = await apiJson(copiedWs, '/api/encryption/secure', 'POST', {
            action: 'authenticate',
            password: localCopyPassphrase,
          });
          expect(authCopy.status).toBe(200);

          const mergedInCopy = await withBrowserEnv(copiedWs, () =>
            uploadAndRestore(copiedWs, archiveBytes, allSelections, 'copy-data.zip'),
          );
          expect(mergedInCopy.state).toBe('finished');
          expect(mergedInCopy.restore?.stillNeeded).toBeUndefined();

          await flujo.restart();
          await apiJson(copiedWs, '/api/encryption/secure', 'POST', {
            action: 'authenticate',
            password: localCopyPassphrase,
          });
          const secretsInCopy = (await apiJson<{ variables: Record<string, { value: string }> }>(
            copiedWs,
            '/api/env?includeSecrets=true',
          )).body.variables;
          expect(secretsInCopy.SHARED_WEBHOOK_SECRET.value).toBe('whsec-998877');
        });
      } finally {
        await cleanupWorkspace(sourceWs);
        await cleanupWorkspace(emptyWs);
        if (copiedWs) await cleanupWorkspace(copiedWs);
      }
    },
  },
  {
    what: 'restores backups of version 3.51.4 (both thin v1.2 with single-file chats and v1.1 with encrypted keys) and handles backups cut off in the middle',
    state: 'truncated zip archive, damaged chat entry inside valid zip, 3.51.4 v1.2 thin models/apps/chat, and 3.51.4 v1.1 password-encrypted keys',
    run: async () => {
      const ws = await makeWorkspace(nextId('Compat 3514'));
      const legacyPwSource = await makeWorkspace(nextId('Legacy 11 Source'));
      const legacyPwTarget = await makeWorkspace(nextId('Legacy 11 Target'));
      try {
        const playedBaseUrl = (await apiJson<Model[]>('default-workspace', '/api/model')).body[0].baseUrl;
        await apiJson<Model>(ws, '/api/model', 'POST', {
          id: 'existing-router',
          name: 'openai/gpt-5',
          displayName: 'Existing Router',
          provider: 'openrouter',
          adapter: 'openai',
          baseUrl: 'https://openrouter.ai/api/v1',
          ApiKey: 'sk-keep-my-existing-key',
        });

        // 1) Backup cut off in the middle (truncated zip bytes) -> fails with 'invalid' without harming existing data
        const validZip = new JSZip();
        validZip.file('backup-info.json', JSON.stringify({
          version: '1.2',
          timestamp: new Date().toISOString(),
          selections: ['models', 'chatHistory'],
        }));
        validZip.file(`storage/${StorageKey.MODELS}.json`, JSON.stringify([
          { id: 'never-imported', name: 'gpt-4o', displayName: 'Never Imported', provider: 'openai' },
        ]));
        const wholeBytes = await validZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
        const cutInHalf = wholeBytes.subarray(0, Math.floor(wholeBytes.length / 2));

        const truncatedJob = await withBrowserEnv(ws, () =>
          uploadAndRestore(ws, cutInHalf, ['models', 'chatHistory'], 'cut-in-middle.zip'),
        );
        expect(truncatedJob.state).toBe('failed');
        expect(truncatedJob.error).toBe('invalid');
        const modelsAfterTruncated = (await apiJson<Model[]>(ws, '/api/model')).body;
        expect(modelsAfterTruncated.some(m => m.id === 'never-imported')).toBe(false);
        expect(modelsAfterTruncated.some(m => m.id === 'existing-router')).toBe(true);

        // 2) Archive where one chat entry is cut off mid-JSON while another chat & model are intact -> partial restore naming damaged chat in leftOut
        const partialZip = new JSZip();
        partialZip.file('backup-info.json', JSON.stringify({
          version: '1.2',
          timestamp: new Date().toISOString(),
          selections: ['models', 'chatHistory'],
        }));
        partialZip.file(`storage/${StorageKey.MODELS}.json`, JSON.stringify([
          { id: 'local-from-partial', name: 'played', displayName: 'Local From Partial', provider: 'ollama', baseUrl: playedBaseUrl },
        ]));
        partialZip.file('storage/conversations/intact-3514-chat.json', JSON.stringify({
          conversationId: 'intact-3514-chat',
          title: 'Intact 3.51.4 Chat',
          flowId: 'agent',
          status: 'completed',
          createdAt: Date.now() - 10_000,
          updatedAt: Date.now() - 5_000,
          messages: [
            { id: 'old-u1', role: 'user', content: 'Hello in 3.51.4 single-file format', timestamp: Date.now() - 9_000 },
            { id: 'old-a1', role: 'assistant', content: 'Answered in 3.51.4 single-file format', timestamp: Date.now() - 8_000 },
          ],
        }));
        partialZip.file(
          'storage/conversations/cutoff-chat.json',
          '{"conversationId":"cutoff-chat","title":"Half Written Report","messages":[{"id":"m1","role":"user","content":"unclosed',
        );
        const partialBytes = await partialZip.generateAsync({ type: 'uint8array' });
        const partialJob = await withBrowserEnv(ws, () =>
          uploadAndRestore(ws, partialBytes, ['models', 'chatHistory'], 'one-damaged-chat.zip'),
        );
        expect(partialJob.state).toBe('finished');
        expect(partialJob.restore?.status).toBe('partial');
        expect(partialJob.leftOut).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ selection: 'chatHistory', name: 'Half Written Report', reason: 'unreadable' }),
          ]),
        );

        // 3) Version 3.51.4 thin backup (v1.2) over existing workspace preserves existing key & shipped MCP launches,
        // and the 3.51.4 single-file chat opens and continues across restart!
        const thin3514 = new JSZip();
        thin3514.file('backup-info.json', JSON.stringify({
          version: '1.2',
          timestamp: new Date().toISOString(),
          selections: ['models', 'mcpServers'],
        }));
        thin3514.file(`storage/${StorageKey.MODELS}.json`, JSON.stringify([
          { id: 'existing-router', name: 'openai/gpt-5', displayName: 'Router From 3.51.4', provider: 'openrouter' },
        ]));
        thin3514.file(`storage/${StorageKey.MCP_SERVERS}.json`, JSON.stringify({
          bash: { transport: 'stdio', folder: 'LegacyTools', disabled: false },
        }));
        const thin3514Bytes = await thin3514.generateAsync({ type: 'uint8array' });
        const thinJob = await withBrowserEnv(ws, () =>
          uploadAndRestore(ws, thin3514Bytes, ['models', 'mcpServers'], 'flujo-3.51.4.zip'),
        );
        expect(thinJob.state).toBe('finished');
        expect(thinJob.restore?.stillNeeded).toBeUndefined();
        const routerNow = (await apiJson<Model>(ws, '/api/model/existing-router')).body;
        expect(routerNow.displayName).toBe('Router From 3.51.4');
        expect(routerNow.ApiKey).toBeTruthy();

        await flujo.restart();
        await withWorkspaceFetch(ws, async () => {
          const opened3514 = await flujo.api().openChat('intact-3514-chat', {});
          expect(opened3514.messages.map(m => m.content)).toEqual([
            'Hello in 3.51.4 single-file format',
            'Answered in 3.51.4 single-file format',
          ]);
        });

        // 4) Version 3.51.4 / v1.1 password-protected backup carrying encryption_key.json + encrypted credentials
        const legacyPw = 'legacy-3514-backup-password!';
        const initSource = await apiJson<{ success: boolean }>(legacyPwSource, '/api/encryption/secure', 'POST', {
          action: 'initialize',
          password: legacyPw,
        });
        expect(initSource.status).toBe(200);
        expect((await apiJson<{ locked: boolean; protection: string }>(legacyPwSource, '/api/encryption/secure')).body)
          .toMatchObject({ protection: 'passphrase', locked: false });

        const modelSource = await apiJson<Model>(legacyPwSource, '/api/model', 'POST', {
          id: 'v11-keyed-ai',
          name: 'played',
          displayName: 'V1.1 Keyed AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: playedBaseUrl,
          ApiKey: 'sk-v11-carried-secret',
        });
        expect(modelSource.status).toBe(201);

        const envSource = await apiJson(legacyPwSource, '/api/env', 'POST', {
          action: 'setAll',
          variables: { V11_SECRET: { value: 'carried-from-v11', metadata: { isSecret: true } } },
        });
        expect(envSource.status).toBe(200);

        const v11Zip = new JSZip();
        v11Zip.file('backup-info.json', JSON.stringify({
          version: '1.1',
          timestamp: new Date().toISOString(),
          selections: ['encryptionKey', 'models', 'globalEnvVars'],
        }));
        const sourceDbDir = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', legacyPwSource, 'db');
        for (const key of [StorageKey.ENCRYPTION_KEY, StorageKey.MODELS, StorageKey.GLOBAL_ENV_VARS]) {
          v11Zip.file(`storage/${key}.json`, await fs.readFile(path.join(sourceDbDir, `${key}.json`), 'utf8'));
        }
        const v11Bytes = await v11Zip.generateAsync({ type: 'uint8array' });

        // Upload and confirm the v1.1 backup: once encryption_key.json lands, the workspace locks (423) until unlocked with legacyPw
        const v11JobId = await withBrowserEnv(legacyPwTarget, async () => {
          const uploadId = randomUUID();
          await uploadInParts(
            new File([new Uint8Array(v11Bytes)], 'flujo-v1.1-keys.zip', { type: 'application/zip' }),
            `&workspace=${encodeURIComponent(legacyPwTarget)}`,
            { id: uploadId },
          );
          const started = (await apiJson<{ backup: BackupJob }>(legacyPwTarget, '/api/backups', 'POST', {
            selections: ['encryptionKey', 'models', 'globalEnvVars'],
            from: { uploadId, fileName: 'flujo-v1.1-keys.zip' },
            look: true,
          })).body.backup;
          const reviewed = await waitForBackupJob(legacyPwTarget, started.id, j => j.state === 'review' || j.state === 'failed');
          expect(reviewed.state).toBe('review');
          await apiJson(legacyPwTarget, `/api/backups/${started.id}`, 'POST', { confirmed: true });
          return started.id;
        });

        await waitUntil(async () => {
          const poll = await apiJson<{ backups?: BackupJob[] }>(legacyPwTarget, '/api/backups');
          if (poll.status === 423) return true;
          const jobNow = poll.body.backups?.find(b => b.id === v11JobId);
          return jobNow?.state === 'finished';
        }, { waitingFor: 'v1.1 restore to lock the target workspace with its restored encryption key' });

        const unlockV11 = await apiJson(legacyPwTarget, '/api/encryption/secure', 'POST', {
          action: 'authenticate',
          password: legacyPw,
        });
        expect(unlockV11.status).toBe(200);

        const v11Restore = await waitForBackupJob(legacyPwTarget, v11JobId, j => j.state === 'finished' || j.state === 'failed');
        expect(v11Restore.state).toBe('finished');
        expect(v11Restore.restore?.stillNeeded).toBeUndefined();

        const restoredSecrets = (await apiJson<{ variables: Record<string, { value: string }> }>(
          legacyPwTarget,
          '/api/env?includeSecrets=true',
        )).body.variables;
        expect(restoredSecrets.V11_SECRET.value).toBe('carried-from-v11');
      } finally {
        await cleanupWorkspace(ws);
        await cleanupWorkspace(legacyPwSource);
        await cleanupWorkspace(legacyPwTarget);
      }
    },
  },
  {
    what: 'makes, renames, updates folders of, switches between, and deletes a workspace with Undo while a chat is actively streaming in it, across restarts',
    state: 'in-flight streaming chat in a workspace that is renamed, given roots, switched away from, deleted, restarted, brought back, and deleted for good',
    run: async () => {
      const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-ws-root-'));
      const liveWs = await makeWorkspace(nextId('Studio Live'));
      const otherWs = await makeWorkspace(nextId('Studio Other'));
      try {
        const { runWithWorkspace } = flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const { flowService: backendFlows } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const [models, agent] = await Promise.all([
          loadItem('models' as StorageKey, []),
          backendFlows.getFlow('agent'),
        ]);
        for (const target of [liveWs, otherWs]) {
          await runWithWorkspace(target, async () => {
            await saveItem('models' as StorageKey, models);
            await backendFlows.saveFlow(agent!);
          });
        }

        const streamChat = nextId('live-ws-stream');
        const partialWords = 'Drafting architecture section 1... ';
        flujo.ai.thinks = true;
        await withWorkspaceFetch(liveWs, async () => {
          await flujo.api().sendMessage(streamChat, {
            clientId: 's1',
            text: `stream-in-${streamChat}`,
            when: 'after',
            setup: realSetup,
          });
          await flujo.ai.begin(`stream-in-${streamChat}`, partialWords);
          await waitUntil(
            async () => JSON.stringify(await flujo.api().openChat(streamChat, {})).includes(partialWords),
            { waitingFor: 'the first streamed words to appear in liveWs' },
          );
        });

        const patchRes = await realFetch('/api/workspaces', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: liveWs, title: 'Renamed Live Studio', roots: [rootDir] }),
        });
        expect(patchRes.status).toBe(200);
        const listedAfterRename = ((await (await realFetch('/api/workspaces')).json()) as {
          workspaces: Array<{ name: string; title?: string; roots?: string[] }>;
        }).workspaces;
        expect(listedAfterRename.find(w => w.name === liveWs)).toMatchObject({
          name: liveWs,
          title: 'Renamed Live Studio',
          roots: [rootDir],
        });
        expect(flujo.ai.isThinkingAbout(`stream-in-${streamChat}`)).toBe(true);

        const sideChat = nextId('other-ws-chat');
        await withWorkspaceFetch(otherWs, async () => {
          await flujo.api().sendMessage(sideChat, {
            clientId: 'o1',
            text: `quick-in-${sideChat}`,
            when: 'after',
            setup: realSetup,
          });
          await flujo.ai.goOn(`quick-in-${sideChat}`, 'Answered in otherWs.');
          await waitUntil(
            async () => (await flujo.api().openChat(sideChat, {})).row.status === 'completed',
            { waitingFor: 'otherWs chat to complete while liveWs keeps streaming' },
          );
          const otherList = await flujo.api().list({});
          expect(otherList.rows.some(item => item.id === streamChat)).toBe(false);
        });
        expect(flujo.ai.isThinkingAbout(`stream-in-${streamChat}`)).toBe(true);

        const unsaved = (globalThis as unknown as { __flujoUnsavedIndexes?: Set<{ save(): Promise<void> }> }).__flujoUnsavedIndexes;
        if (unsaved) await Promise.all([...unsaved].map(list => list.save()));

        const delRes = await realFetch('/api/workspaces', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: liveWs }),
        });
        expect(delRes.status).toBe(200);
        expect((await realFetch(withWorkspaceUrl('/v1/models', liveWs))).status).toBe(404);

        const trashList = (await (await realFetch('/api/workspaces/deleted')).json()) as TrashEntry[];
        expect(trashList.find(t => t.itemId === liveWs)?.label).toBe('Renamed Live Studio');

        await waitUntil(() => !flujo.ai.isThinkingAbout(`stream-in-${streamChat}`), {
          waitingFor: 'deleted workspace streaming run to pause into trash',
        });
        const trashFolder = path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', liveWs, 'db', 'conversation-trash');
        await waitUntil(
          async () => (await fs.readdir(trashFolder, { recursive: true }).catch(() => [])).some(f => String(f).endsWith(`${streamChat}.json`)),
          { waitingFor: 'the streaming chat to be saved in conversation-trash before restart' },
        );

        await flujo.restart();
        flujo.ai.thinks = true;

        const restoreWsRes = await realFetch(`/api/workspaces/deleted/${encodeURIComponent(liveWs)}`, { method: 'POST' });
        expect(restoreWsRes.status).toBe(200);

        await waitUntil(() => flujo.ai.isThinkingAbout(partialWords), {
          waitingFor: 'restored workspace chat to resume from its partial words',
        });
        await flujo.ai.goOn(partialWords, 'and section 2 finished.');
        flujo.ai.thinks = false;
        await flujo.rest();

        await withWorkspaceFetch(liveWs, async () => {
          const finalSnap = await flujo.api().openChat(streamChat, {});
          expect(finalSnap.row.status).toBe('completed');
          expect(finalSnap.messages.some(m => String(m.content).includes('and section 2 finished.'))).toBe(true);
        });

        await realFetch('/api/workspaces', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: liveWs }),
        });
        const forGoodRes = await realFetch(`/api/workspaces/deleted/${encodeURIComponent(liveWs)}`, { method: 'DELETE' });
        expect(forGoodRes.status).toBe(200);

        const recreated = await makeWorkspace('Studio Recreated Clean');
        try {
          await withWorkspaceFetch(recreated, async () => {
            expect((await flujo.api().list({})).rows).toEqual([]);
          });
        } finally {
          await cleanupWorkspace(recreated);
        }
      } finally {
        flujo.ai.thinks = false;
        await cleanupWorkspace(liveWs);
        await cleanupWorkspace(otherWs);
        await fs.rm(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
];
describe('everyday work with backups, restores, and workspaces', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
