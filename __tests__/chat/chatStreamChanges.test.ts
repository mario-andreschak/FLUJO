/** `GET /v1/chat/stream?changes=` tells a window which part of its workspace changed, and is silent otherwise. */
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));

import { GET } from '@/app/v1/chat/stream/route';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { executionStreamAdmission } from '@/backend/execution/flow/engine/executionStream';
import type { ChangeTopic } from '@/shared/types/changes';
import { deleteCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { waitUntil } from '../helpers/waitFor';

const previousRoot = process.env.FLUJO_DATA_DIR;
let root: string;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-changes-'));
  process.env.FLUJO_DATA_DIR = root;
  await fs.mkdir(getWorkspaceDataDir(), { recursive: true });
});
afterAll(async () => {
  if (previousRoot === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousRoot;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Word { name: string; data: unknown }

async function follow(changes = 'only') {
  const abort = new AbortController();
  const response = await GET(new NextRequest(`http://localhost:4200/v1/chat/stream?changes=${changes}`, { headers: { host: 'localhost:4200' }, signal: abort.signal }));
  expect(response.status).toBe(200);
  const words: Word[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let text = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      const frames = text.split('\n\n');
      text = frames.pop()!;
      for (const frame of frames) {
        const match = /^event: (.+)\ndata: (.+)$/.exec(frame);
        if (match) words.push({ name: match[1], data: JSON.parse(match[2]) });
      }
    }
  })();
  await waitUntil(() => words.some((word) => word.name === 'unchanged'));
  return {
    words,
    changed: () => words.filter((word) => word.name === 'changed').flatMap((word) => (word.data as { topics: ChangeTopic[] }).topics),
    async end() { abort.abort(); await reading; },
  };
}

it('says which part a saved or deleted thing belongs to', async () => {
  const window = await follow();
  expect(window.words[0].name).toBe('hello');
  expect(Math.abs(Date.now() - (window.words[0].data as { now: number }).now)).toBeLessThan(60_000);
  await saveCollectionItem('chat-goals', 'a', { conversationId: 'a' });
  await saveCollectionItem('persona-memories', 'm', { id: 'm' });
  await deleteCollectionItem('chat-goals', 'a');
  await waitUntil(() => window.changed().includes('personas') && window.changed().includes('goals'));
  expect(new Set(window.changed())).toEqual(new Set(['goals', 'personas']));
  await window.end();
  expect(executionStreamAdmission.diagnostics().active).toBe(0);
});

it('says changes close together in one word', async () => {
  const window = await follow();
  for (const topic of ['goals', 'personas', 'goals'] as const) tellChange(topic);
  await waitUntil(() => window.changed().length > 0);
  expect(window.changed()).toEqual(['goals', 'personas']);
  await window.end();
});

it('says at the start for how long each part has been the same', async () => {
  tellChange('teams');
  const window = await follow();
  const sameFor = window.words.find(({ name }) => name === 'unchanged')!.data as Record<ChangeTopic, number>;
  expect(sameFor.teams).toBeLessThan(5_000);
  expect(sameFor.projects).toBeGreaterThanOrEqual(sameFor.teams);
  await window.end();
});

it('hears nothing from another workspace', async () => {
  const window = await follow();
  runWithWorkspace('elsewhere', () => tellChange('teams'));
  tellChange('projects');
  await waitUntil(() => window.changed().length > 0);
  expect(window.changed()).toEqual(['projects']);
  await window.end();
});

it('tells the start and the end of a run, and its steps only as work', async () => {
  const window = await follow();
  const save = (value: object) => saveCollectionItem('conversations', 'chat', value);
  const chats = () => window.changed().filter((topic) => topic === 'chats').length;
  await save({ status: 'running', title: 'One' });
  await waitUntil(() => chats() === 1);
  const before = window.changed().length;
  for (let step = 0; step < 5; step += 1) await save({ status: 'running', title: 'One', step });
  await waitUntil(() => window.changed().length > before);
  expect(window.changed().slice(before)).toEqual(['work']);
  executionEventBus.emit('other-chat', { type: 'run:start', runId: 'r', nodeId: 'n' } as never);
  await waitUntil(() => chats() === 2);
  await save({ status: 'running', title: 'Two' });
  await waitUntil(() => chats() === 3);
  await save({ status: 'completed', title: 'Two' });
  await waitUntil(() => chats() === 4);
  touchConversationsInIndex(['chat']);
  await waitUntil(() => chats() === 5);
  await window.end();
});

it('says changes too on the stream of a chat list, and refuses what it does not know', async () => {
  const window = await follow('too');
  expect(window.words.map((word) => word.name)).toEqual(['hello', 'ping', 'unchanged']);
  tellChange('projects');
  await waitUntil(() => window.changed().length > 0);
  expect(window.changed()).toEqual(['projects']);
  await window.end();
  const refused = await GET(new NextRequest('http://localhost:4200/v1/chat/stream?changes=all', { headers: { host: 'localhost:4200' } }));
  expect(refused.status).toBe(400);
});
