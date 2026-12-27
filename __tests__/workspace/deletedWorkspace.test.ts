/**
 * A workspace is deleted at once and comes back with everything in it, also with the answer that was being written. In
 * FLUJO with its real routes, runs and files.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import timers from 'node:timers/promises';
import type { StorageKey } from '@/shared/types/storage';
import type { GoneWorkspace } from '@/shared/types/gone';
import type { TrashEntry } from '@/shared/types/trash';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const NAME = 'Garden & house';
const DAY_MS = 86_400_000;
const words = 'Dear Ada, we meet on Mon';
let flujo: RealChatServer;
let side = '';
let realFetch: typeof fetch;

const workspaces = () => flujo.part<typeof import('@/utils/workspace')>('utils/workspace');
const deletion = () => flujo.part<typeof import('@/backend/services/workspace/workspaceDeletion')>('backend/services/workspace/workspaceDeletion');
const folder = (...parts: string[]) => path.join(process.env.FLUJO_DATA_DIR!, 'workspaces', side, ...parts);

async function ask<Answer>(method: string, address: string, body?: object): Promise<{ status: number; body: Answer }> {
  const answer = await realFetch(address, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: answer.status, body: await answer.json() as Answer };
}
const names = async () => (await ask<{ workspaces: { name: string }[] }>('GET', '/api/workspaces')).body.workspaces.map(({ name }) => name);
const remove = () => ask('DELETE', '/api/workspaces', { name: side });
const bringBack = () => ask('POST', `/api/workspaces/deleted/${side}`);
const removeForGood = () => ask('DELETE', `/api/workspaces/deleted/${side}`);
const listed = async () => (await ask<TrashEntry[]>('GET', '/api/workspaces/deleted')).body;

const open = (chat: string) => flujo.api().openChat(chat, {});
const talk = async (chat: string) => (await open(chat)).messages.map(({ flujoNotice, content }) => flujoNotice ?? content);

/** A new workspace with an agent, and every request of the chat page goes there. */
async function newWorkspace(): Promise<void> {
  const made = await ask<{ workspace: { name: string } }>('POST', '/api/workspaces', { name: NAME });
  expect(made.status).toBe(201);
  side = made.body.workspace.name;
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const [models, agent] = await Promise.all([loadItem('models' as StorageKey, []), flowService.getFlow('agent')]);
  await workspaces().runWithWorkspace(side, async () => {
    await saveItem('models' as StorageKey, models);
    await flowService.saveFlow(agent!);
  });
}

beforeAll(async () => {
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
  globalThis.fetch = ((address: string, init?: RequestInit) => {
    const [route, words] = address.split('?');
    const query = new URLSearchParams(words);
    query.set('workspace', side);
    return realFetch(`${route}?${query}`, init);
  }) as typeof fetch;
});
beforeEach(newWorkspace);
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
  await remove();
  await removeForGood();
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await flujo.close();
});

const begin = async (chat: string) => {
  flujo.ai.thinks = true;
  await flujo.api().sendMessage(chat, { clientId: `first-${chat}`, text: `letter ${chat}`, when: 'after', setup: realSetup });
  await flujo.ai.begin(`letter ${chat}`, words);
  await waitUntil(async () => JSON.stringify(await open(chat)).includes(words), { waitingFor: 'the first words in the chat' });
};
/** What was asked of the workspace so far is done. */
const atRest = () => waitUntil(() => (globalThis as unknown as { __flujoRestingWorkspaces: { line: Map<string, unknown> } }).__flujoRestingWorkspaces.line.size === 0,
  { waitingFor: 'the workspace to be at rest' });
const isLeftAlone = (chat: string) => waitUntil(() => !flujo.ai.isThinkingAbout(`letter ${chat}`), { waitingFor: 'the AI to be left alone' });
/** FLUJO saves them every few seconds, so one that is killed starts with lists from before. */
const saveLists = () => Promise.all([...(globalThis as unknown as { __flujoUnsavedIndexes: Set<{ save(): Promise<void> }> }).__flujoUnsavedIndexes].map(list => list.save()));
const filesOf = (part: string) => fs.readdir(folder('db', part), { recursive: true }).catch(() => []);
const goesOn = () => waitUntil(() => flujo.ai.isThinkingAbout(words), { waitingFor: 'the AI to go on from its words' });

it.each(['at once', 'after a restart', 'twice'])('comes back with the answer that was being written, which goes on (%s)', async when => {
  const chat = `letter-${when.replaceAll(' ', '-')}`;
  await begin(chat);
  await saveLists();
  expect(await remove()).toMatchObject({ status: 200 });
  expect(await names()).not.toContain(side);
  expect((await fetch('/v1/models')).status).toBe(404);
  await isLeftAlone(chat);
  if (when === 'after a restart') {
    await waitUntil(async () => (await filesOf('conversation-trash')).some(file => file.endsWith(`${chat}.json`)), { waitingFor: 'the chat to be put away' });
    await flujo.restart();
  }

  expect(await bringBack()).toEqual({ status: 200, body: { ok: true } });
  expect(await names()).toContain(side);
  await goesOn();
  if (when === 'twice') {
    await remove();
    await isLeftAlone(chat);
    await bringBack();
    await goesOn();
  }
  expect(await talk(chat)).toEqual([`letter ${chat}`, words, expect.stringMatching(/^(brought_back|restarted)$/)]);
  await flujo.ai.goOn(words, 'day at ten.');
  await flujo.rest();
  expect((await talk(chat)).at(-1)).toBe('day at ten.');
});

it('is listed under its name for 30 days, and says to a window that is open in it what happened', async () => {
  await remove();
  const [entry, ...others] = await listed();
  expect(others).toEqual([]);
  expect(entry).toMatchObject({ id: `workspace~${side}`, kind: 'workspace', itemId: side, label: NAME });
  expect(entry.expiresAt - entry.deletedAt).toBe(30 * DAY_MS);
  expect(await ask<GoneWorkspace>('GET', `/api/workspaces/deleted/${side}`))
    .toEqual({ status: 200, body: { name: NAME, keptUntil: entry.expiresAt, trashId: entry.id } });
  expect((await ask('GET', '/api/workspaces/deleted/never-there')).status).toBe(404);
  expect((await ask('POST', '/api/workspaces/deleted/never-there')).status).toBe(404);
});

it('can be deleted for good, and a new one of the same name begins empty', async () => {
  await fs.writeFile(folder('userdata', 'note.txt'), 'old');
  await remove();
  const before = side;
  expect(await removeForGood()).toEqual({ status: 200, body: { ok: true } });
  expect(await listed()).toEqual([]);
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await bringBack()).status).toBe(404);
  await newWorkspace();
  expect(side).not.toBe(before);
  await expect(fs.access(folder('userdata', 'note.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('goes for good only when nothing starts in it any more, so nothing of it is left', async () => {
  const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
  const order: string[] = [];
  let goOn = () => {};
  const held = new Promise<void>(resolve => { goOn = resolve; });
  await remove();
  await atRest();
  const start = jest.spyOn(workspaces().runWithWorkspace(side, getSchedulerService), 'start').mockImplementation(async () => {
    await held;
    await fs.mkdir(folder('db', 'written-late'), { recursive: true });
    order.push('the start has ended');
  });
  await bringBack();
  await waitUntil(() => start.mock.calls.length > 0, { waitingFor: 'the workspace to start again' });
  await remove();
  const { rm } = fs;
  const removing = jest.spyOn(fs, 'rm').mockImplementation((target, options) => {
    if (path.basename(path.dirname(String(target))) === side) order.push('its folder goes');
    return rm(target, options);
  });
  const removed = removeForGood();
  await waitUntil(async () => (await listed()).length === 0, { waitingFor: 'the workspace to leave the list' });
  goOn();
  expect(await removed).toEqual({ status: 200, body: { ok: true } });
  removing.mockRestore();
  expect([...new Set(order)]).toEqual(['the start has ended', 'its folder goes']);
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('goes by itself once its time is over, and not before', async () => {
  await remove();
  const [{ expiresAt }] = await listed();
  await deletion().clearExpiredWorkspaces(expiresAt - 1);
  await expect(fs.access(folder())).resolves.toBeUndefined();
  await deletion().clearExpiredWorkspaces(expiresAt + DAY_MS);
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
});

const deletedLongAgo = async () => {
  await remove();
  await atRest();
  const longAgo = Date.now() / 1000 - 31 * 86_400;
  await fs.utimes(folder('.deleted'), longAgo, longAgo);
};

it('is a workspace like any other again when an earlier FLUJO, which does not know that it was deleted, had it open', async () => {
  await deletedLongAgo();
  await fs.writeFile(folder('userdata', 'note.txt'), 'written there');
  await workspaces().runWithWorkspace(side, () =>
    flujo.part<typeof import('@/backend/services/mcp/shippedServerMigration')>('backend/services/mcp/shippedServerMigration').migrateShippedMcpServers());
  await deletion().clearExpiredWorkspaces();
  expect(await names()).toContain(side);
  expect(await fs.readFile(folder('userdata', 'note.txt'), 'utf8')).toBe('written there');
});

it('stays for 30 days after the last thing that was written in it', async () => {
  await deletedLongAgo();
  await fs.writeFile(folder('userdata', 'note.txt'), 'written later');
  await deletion().clearExpiredWorkspaces();
  expect(await fs.readFile(folder('userdata', 'note.txt'), 'utf8')).toBe('written later');
  await deletion().clearExpiredWorkspaces(Date.now() + 31 * DAY_MS);
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('stays back when Undo starts as soon as the deleted mark is saved', async () => {
  const writeFile = fs.writeFile.bind(fs);
  const marked = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const writing = jest.spyOn(fs, 'writeFile').mockImplementation((async (...args: Parameters<typeof fs.writeFile>) => {
    await writeFile(...args);
    if (String(args[0]).endsWith(`${path.sep}.deleted`)) {
      marked.resolve();
      await goOn.promise;
    }
  }) as typeof fs.writeFile);
  const starts = globalThis as typeof globalThis & {
    __flujo_workspace_init_promises?: Map<string, Promise<void>>;
  };
  const startedBeforeUndo = starts.__flujo_workspace_init_promises?.get(side);
  const removing = deletion().deleteWorkspace(side);
  await marked.promise;
  const restoring = deletion().restoreWorkspace(side);
  goOn.resolve();
  await Promise.all([removing, restoring]);
  let startedAfterUndo: Promise<void> | undefined;
  await waitUntil(() => {
    startedAfterUndo = starts.__flujo_workspace_init_promises?.get(side);
    return Boolean(startedAfterUndo && startedAfterUndo !== startedBeforeUndo);
  }, { waitingFor: 'the restored workspace to start again' });
  await startedAfterUndo;
  await workspaces().runWithWorkspace(side, () =>
    flujo.part<typeof import('@/backend/services/spotlight')>('backend/services/spotlight').refreshSpotlightServers());
  await atRest();
  writing.mockRestore();
  expect(await workspaces().workspaceDeletedAt(side)).toBeUndefined();
});

it('is deleted when it is deleted again while "Undo" still waits, and comes back whole after that', async () => {
  await begin('again');
  await remove();
  const undone = bringBack();
  await remove();
  await undone;
  await atRest();
  expect(await names()).not.toContain(side);
  await isLeftAlone('again');
  await bringBack();
  expect(await names()).toContain(side);
  await goesOn();
});

it('is deleted although an app does not close, and although a program holds a file of it', async () => {
  const { mcpService } = flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
  const closing = jest.spyOn(mcpService, 'disconnectAll').mockRejectedValue(new Error('It does not answer.'));
  expect((await remove()).status).toBe(200);
  await waitUntil(() => closing.mock.calls.length > 0, { waitingFor: 'the apps to be closed' });
  closing.mockRestore();

  const { rm } = fs;
  const held = folder('userdata');
  jest.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
    if (String(target) === held) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return rm(target, options);
  });
  expect((await removeForGood()).status).toBe(200);
  expect(await listed()).toEqual([]);
  expect((await bringBack()).status).toBe(404);
  expect(await names()).not.toContain(side);
  jest.mocked(fs.rm).mockRestore();
  await deletion().clearExpiredWorkspaces();
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('goes for good at once although a chat in it never comes to rest', async () => {
  const { rename } = fs;
  const letGo = Promise.withResolvers<void>();
  const moving = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (/conversation-trash[\\/]\d+-/.test(String(to))) await letGo.promise;
    return rename(from, to);
  });
  const { setTimeout: sleep } = timers;
  const pauses = jest.spyOn(timers, 'setTimeout').mockImplementation((ms, ...rest) => sleep(Math.min(ms ?? 0, 100), ...rest));
  await begin('stuck');
  await remove();
  await waitUntil(() => moving.mock.calls.some(([, to]) => /conversation-trash[\\/]\d+-/.test(String(to))), { waitingFor: 'the chat to be moved' });
  expect((await removeForGood()).status).toBe(200);
  expect(await names()).not.toContain(side);
  letGo.resolve();
  pauses.mockRestore();
  moving.mockRestore();
});

it('does not come back with something that waited for room on the disk when it was deleted for good', async () => {
  const { allWaitingSaves, saveUntilStored } = flujo.part<typeof import('@/utils/durableSave')>('utils/durableSave');
  let isFull = true;
  const late = folder('db', 'late', 'words.json');
  const saved = workspaces().runWithWorkspace(side, () => saveUntilStored(async () => {
    if (isFull) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    await fs.mkdir(path.dirname(late), { recursive: true });
    await fs.writeFile(late, 'late');
  }, { kind: 'chat', id: 'late' }));
  const ended = expect(saved).rejects.toThrow('removed for good');
  const waits = () => allWaitingSaves().some(({ id }) => id === 'late');
  await waitUntil(waits, { waitingFor: 'the disk to be full' });
  await remove();
  expect((await removeForGood()).status).toBe(200);
  isFull = false;
  await ended;
  expect(waits()).toBe(false);
  await expect(fs.access(folder())).rejects.toMatchObject({ code: 'ENOENT' });
});

it('starts none of its automations until it is back', async () => {
  const inSide = <T>(task: () => T) => workspaces().runWithWorkspace(side, task);
  const { getSchedulerService } = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler');
  const scheduler = inSide(getSchedulerService);
  await inSide(() => scheduler.start());
  const { execution } = await inSide(() => scheduler.create({
    name: 'Every hour', enabled: true, flowId: 'agent', prompt: 'Look around', trigger: { type: 'schedule', cron: '0 * * * *' },
  } as Parameters<typeof scheduler.create>[0]));
  const nextRun = async () => (await inSide(() => scheduler.list())).find(one => one.execution.id === execution!.id)!.status.nextRun;
  expect(await nextRun()).toBeTruthy();
  await remove();
  await waitUntil(async () => !(await nextRun()), { waitingFor: 'the automation to rest' });
  await bringBack();
  expect(await nextRun()).toBeTruthy();
});
