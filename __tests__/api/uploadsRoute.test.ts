import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T): T => handler }));

import { DELETE, PUT } from '@/app/api/uploads/[uploadId]/route';
import { POST as prepare } from '@/app/api/chat/attachments/route';
import { POST as keep } from '@/app/v1/chat/conversations/[conversationId]/resources/route';
import { uploadedFile } from '@/backend/services/uploads';
import { executeRunResourceTool } from '@/backend/execution/flow/handlers/runResourceTools';
import { DEFAULT_RUN_RESOURCE_SETTINGS } from '@/shared/types/runResources';
import { getRunResourceSettings, sweepOldRunResources, writeRunResource } from '@/backend/services/runResources';

const DAY = 86_400_000;

function put(id: string, bytes: Uint8Array | string, offset = 0, size = bytes.length) {
  const request = new Request(`http://localhost:4200/api/uploads/${id}?offset=${offset}&size=${size}`, {
    method: 'PUT', headers: { host: 'localhost:4200' }, body: bytes as BodyInit,
  }) as unknown as NextRequest;
  return PUT(request, { params: Promise.resolve({ uploadId: id }) });
}

async function upload(bytes: Uint8Array | string): Promise<string> {
  const id = randomUUID();
  expect((await put(id, bytes)).status).toBe(200);
  return id;
}

function read(id: string, name: string) {
  const query = new URLSearchParams({ upload: id, name });
  return prepare(new Request(`http://localhost:4200/api/chat/attachments?${query}`, { method: 'POST' }) as unknown as NextRequest);
}

function keepWith(conversationId: string, body: unknown) {
  const request = new Request(`http://localhost:4200/v1/chat/conversations/${conversationId}/resources`, {
    method: 'POST', headers: { host: 'localhost:4200' }, body: JSON.stringify(body),
  }) as unknown as NextRequest;
  return keep(request, { params: Promise.resolve({ conversationId }) });
}

const readResource = (conversationId: string, args: Record<string, unknown>) =>
  executeRunResourceTool('read_resource', args, { conversationId });

afterEach(() => jest.restoreAllMocks());

describe('/api/uploads/[uploadId]', () => {
  it('puts the parts of a file together, also when one is sent twice', async () => {
    const id = randomUUID();
    await expect((await put(id, 'one,', 0, 13)).json()).resolves.toEqual({ received: 4 });
    await expect((await put(id, 'two,', 4, 13)).json()).resolves.toEqual({ received: 8 });
    await expect((await put(id, 'two,', 4, 13)).json()).resolves.toEqual({ received: 8 });
    await expect((await put(id, 'three', 8, 13)).json()).resolves.toEqual({ received: 13 });
    await expect(fs.readFile((await uploadedFile(id))!.path, 'utf8')).resolves.toBe('one,two,three');
  });

  it('tells a sender that is ahead where to go on', async () => {
    const id = await upload('one');
    const answer = await put(id, 'later', 9, 14);
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({ received: 3 });
  });

  it('says before it starts when the disk has too little room', async () => {
    jest.spyOn(fs, 'statfs').mockResolvedValue({ bavail: 10, bsize: 1 } as Awaited<ReturnType<typeof fs.statfs>>);
    const id = randomUUID();
    const answer = await put(id, 'first part', 0, 5_000_000_000);
    expect(answer.status).toBe(507);
    await expect(answer.json()).resolves.toMatchObject({ freeBytes: 10, neededBytes: 5_000_000_000 });
    await expect(uploadedFile(id)).resolves.toBeUndefined();
  });

  it('forgets a file on request, and one nobody came back for', async () => {
    const taken = await upload('taken away');
    await DELETE(new Request('http://localhost') as unknown as NextRequest, { params: Promise.resolve({ uploadId: taken }) });
    await expect(uploadedFile(taken)).resolves.toBeUndefined();

    const abandoned = await upload('abandoned');
    const longAgo = new Date(Date.now() - 8 * DAY);
    await fs.utimes((await uploadedFile(abandoned))!.path, longAgo, longAgo);
    const fresh = await upload('fresh');
    await expect(uploadedFile(abandoned)).resolves.toBeUndefined();
    await expect(uploadedFile(fresh)).resolves.toMatchObject({ size: 5 });
  });

  it('takes only upload ids as names', async () => {
    expect((await put('..%2Fsettings', 'x')).status).toBe(400);
  });
});

describe('a file that is too long for one message', () => {
  const html = `<p>first line</p>${'<p>filler</p>'.repeat(60_000)}<p>the last secret word</p>`;

  it('goes with its start, and the AI finds the rest in the chat', async () => {
    const answer = await (await read(await upload(html), 'export.xls')).json();
    expect(answer).toMatchObject({ kind: 'text', note: { code: 'text', shortened: { kept: 400_000, total: html.length } }, stored: { text: true } });
    expect(answer.text).toBe(html.slice(0, 400_000));

    const chat = randomUUID();
    const { uri } = await (await keepWith(chat, { ...answer.stored, name: 'export.xls', mimeType: 'text/plain' })).json();
    expect(uri).toMatch(new RegExp(`^flujo://run/${chat}/`));
    await expect(uploadedFile(answer.stored.uploadId)).resolves.toBeUndefined();

    const found = await readResource(chat, { uri, search_text: 'secret word' });
    expect(found).toMatchObject({ success: true, data: { complete: true, totalChars: html.length } });
    const start = html.indexOf('the last');
    const end = await readResource(chat, { uri, start_char: start });
    expect(end).toMatchObject({ success: true, data: { content: 'the last secret word</p>', truncated: false } });
  });

  it('keeps a file nothing can be read from, for tools that open it', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 255]);
    const id = await upload(bytes);
    await expect((await read(id, 'model.blend')).json()).resolves.toEqual({ kind: 'note', note: { code: 'name-only' }, stored: { uploadId: id } });

    const chat = randomUUID();
    const { uri } = await (await keepWith(chat, { uploadId: id, name: 'model.blend' })).json();
    const outcome = await readResource(chat, { uri });
    const { localPath } = outcome.data as { localPath: string };
    await expect(fs.readFile(localPath)).resolves.toEqual(Buffer.from(bytes));
  });
});

describe('what a person added to a chat', () => {
  it('stays with the chat whatever its size and age, and takes no room from the tools', async () => {
    const settings = await getRunResourceSettings();
    expect(settings.maxResourceBytes).toBe(DEFAULT_RUN_RESOURCE_SETTINGS.maxResourceBytes);
    const chat = randomUUID();
    const id = randomUUID();
    await upload('makes the folder');
    const handle = await fs.open((await uploadedFile(await upload('x')))!.path.replace(/[^\\/]+$/, id), 'w');
    await handle.truncate(settings.maxConversationBytes + 1);
    await handle.close();

    const { uri } = await (await keepWith(chat, { uploadId: id, name: 'disk.img' })).json();
    const byTool = await writeRunResource({ conversationId: chat, kind: 'text', data: { text: 'result' }, producedBy: { source: 'tool-result' } });
    expect(byTool).not.toHaveProperty('skipped');

    await sweepOldRunResources(Date.now() + 400 * DAY);
    await expect(readResource(chat, { uri })).resolves.toMatchObject({ success: true });
    await expect(readResource(chat, { uri: (byTool as { uri: string }).uri })).resolves.toMatchObject({ success: false });
  });

  it('answers 404 for an upload that is gone', async () => {
    expect((await keepWith(randomUUID(), { uploadId: randomUUID(), name: 'late.txt' })).status).toBe(404);
  });
});
