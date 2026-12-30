/** @jest-environment node */
/** Renaming a file or folder only in its capital letters: one line in Files changed, and Undo and Redo lose nothing. */
jest.mock('node:worker_threads', () => {
  const actual = jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads');
  const nodePath = jest.requireActual<typeof import('node:path')>('node:path');
  const helper = nodePath.resolve(__dirname, '../helpers/diskWithoutCapitals.cjs');
  jest.requireActual(helper);
  const preload = JSON.stringify(helper);
  class PreloadedWorker extends actual.Worker {
    constructor(filename: string | URL, options?: import('node:worker_threads').WorkerOptions) {
      super(options?.eval ? `require(${preload});\n${String(filename)}` : filename, options);
    }
  }
  return { ...actual, Worker: PreloadedWorker };
});
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setEnvironmentData } from 'node:worker_threads';
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/v1/chat/conversations/[conversationId]/files/route';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { askEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import type { BroughtBackFiles, FileChanges, FileStep, TurnFile } from '@/shared/types/earlierFiles';
import { withFiles } from '@/shared/utils/talkTurns';
import { itWithRealShell } from '../helpers/childProcessCapability';
import { chatInFolder, restartKeepingFiles, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats, restartFlujo } from '../helpers/chatOnDisk';

startApps();
beforeAll(async () => {
  await keepLogsNextToChats();
  await restartKeepingFiles();
});

afterAll(async () => {
  setEnvironmentData('flujo-ci-root', '');
  await restartKeepingFiles();
});

const disks: readonly boolean[] = process.platform === 'linux' ? [true, false] : [false];
let count = 0;

interface DiskTurn {
  chat: ChatInFolder;
  collides: boolean;
  changed: () => Promise<FileChanges>;
  steps: (name: string) => Promise<FileStep[]>;
  undo: (body: { paths?: string[]; calls?: number[] }) => Promise<BroughtBackFiles>;
  talk: () => Promise<TurnFile[]>;
  namesIn: (sub?: string) => Promise<string[]>;
  restart: () => Promise<void>;
}

async function onEachDisk(work: (turn: DiskTurn) => Promise<void>): Promise<void> {
  for (const playWithoutCapitals of disks) {
    setEnvironmentData('flujo-ci-root', '');
    const chat = await chatInFolder(`capitals-${count += 1}`);
    const root = path.dirname(chat.folder);
    try {
      if (playWithoutCapitals) setEnvironmentData('flujo-ci-root', root);
      await restartKeepingFiles();
      const params = () => ({ params: Promise.resolve({ conversationId: chat.id }) });
      const request = (query = '', body?: unknown) => new NextRequest(
        `http://localhost:4200/v1/chat/conversations/${chat.id}/files${query}`,
        {
          method: body === undefined ? 'GET' : 'POST',
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: { host: 'localhost:4200' },
        },
      );
      await work({
        chat,
        collides: playWithoutCapitals || process.platform === 'win32' || process.platform === 'darwin',
        changed: async () => await (await GET(request(), params())).json() as FileChanges,
        steps: async (name: string) =>
          (await (await GET(request(`?${new URLSearchParams({ path: chat.at(name) })}`), params())).json() as { steps: FileStep[] }).steps,
        undo: async (body) => await (await POST(request('', body), params())).json() as BroughtBackFiles,
        talk: async () => {
          await flushConversationLog(chat.id);
          return withFiles([], shownMessages((await loadConversationState(chat.id))!).flatMap(m => m.changedFiles ?? []));
        },
        namesIn: async (sub = '') => (await fs.readdir(sub ? chat.at(sub) : chat.folder)).sort(),
        restart: async () => {
          await flushConversationLog(chat.id);
          await restartKeepingFiles();
          await restartFlujo(chat.id);
          await loadConversationState(chat.id);
        },
      });
    } finally {
      setEnvironmentData('flujo-ci-root', '');
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

it('shows a file renamed in its capital letters by the file app as one moved line, and undoes and redoes it', () =>
  onEachDisk(async ({ chat, changed, undo, talk, namesIn }) => {
    await chat.write('notiz.txt', 'klein geschrieben\n');
    await chat.calls('filesystem', 'move', { source: 'notiz.txt', destination: 'Notiz.txt' });

    expect(await namesIn()).toEqual(['Notiz.txt']);
    expect((await changed()).files).toMatchObject([
      { shown: 'Notiz.txt', kind: 'moved', from: 'notiz.txt', canComeBack: true, isChangedSince: false },
    ]);
    const [line] = await talk();
    expect([await talk(), line]).toEqual([
      [expect.objectContaining({ path: 'Notiz.txt', status: 'R', from: 'notiz.txt' })],
      expect.objectContaining({ file: chat.at('Notiz.txt') }),
    ]);

    const back = await undo({ paths: [line.file!], calls: line.calls });
    expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['notiz.txt']);
    expect(await fs.readFile(chat.at('notiz.txt'), 'utf8')).toBe('klein geschrieben\n');
    expect((await changed()).files).toEqual([]);
    expect(await talk()).toMatchObject([{ path: 'Notiz.txt', back: back.id }]);

    const again = await undo({ paths: [line.file!], calls: [back.id] });
    expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['Notiz.txt']);
    expect(await fs.readFile(chat.at('Notiz.txt'), 'utf8')).toBe('klein geschrieben\n');
    expect((await changed()).files).toMatchObject([{ shown: 'Notiz.txt', kind: 'moved', from: 'notiz.txt' }]);
    expect((await talk())[0]).not.toHaveProperty('back');
  }));

itWithRealShell('shows a file renamed in its capital letters by a command as one moved line, and undoes and redoes it', () =>
  onEachDisk(async ({ chat, changed, undo, talk, namesIn }) => {
    await chat.write('größe-überblick.txt', 'Rechnungen vom März\n');
    await chat.runs('mv größe-überblick.txt Größe-Überblick.txt');

    expect(await namesIn()).toEqual(['Größe-Überblick.txt']);
    expect((await changed()).files).toMatchObject([
      { shown: 'Größe-Überblick.txt', kind: 'moved', from: 'größe-überblick.txt', canComeBack: true, isChangedSince: false },
    ]);
    const [line] = await talk();
    expect(await talk()).toMatchObject([{ path: 'Größe-Überblick.txt', status: 'R', from: 'größe-überblick.txt' }]);

    const back = await undo({ paths: [line.file!], calls: line.calls });
    expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['größe-überblick.txt']);
    expect(await fs.readFile(chat.at('größe-überblick.txt'), 'utf8')).toBe('Rechnungen vom März\n');

    const again = await undo({ paths: [line.file!], calls: [back.id] });
    expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['Größe-Überblick.txt']);
    expect(await fs.readFile(chat.at('Größe-Überblick.txt'), 'utf8')).toBe('Rechnungen vom März\n');
  }));

it('shows and undoes a folder renamed in its capital letters, with files and empty subfolders in it and when it is empty', () =>
  onEachDisk(async ({ chat, changed, undo, talk, namesIn }) => {
    await chat.write('ordner/notiz.txt', 'im Ordner\n');
    await fs.mkdir(chat.at('ordner/unterleer'), { recursive: true });
    await fs.mkdir(chat.at('leer'));

    await chat.calls('filesystem', 'move', { source: 'ordner', destination: 'Ordner' });
    await chat.calls('filesystem', 'move', { source: 'leer', destination: 'Leer' });

    expect(await namesIn()).toEqual(['Leer', 'Ordner']);
    expect(await namesIn('Ordner')).toEqual(['notiz.txt', 'unterleer']);
    expect((await changed()).files.map(({ shown, kind, from }) => [shown, kind, from]).sort()).toEqual([
      ['Leer', 'moved', 'leer'],
      ['Ordner/notiz.txt', 'moved', 'ordner/notiz.txt'],
      ['Ordner/unterleer', 'moved', 'ordner/unterleer'],
    ]);
    const lines = await talk();
    expect(lines.map(({ path: p, status, from }) => [p, status, from]).sort()).toEqual([
      ['Leer', 'R', 'leer'],
      ['Ordner/notiz.txt', 'R', 'ordner/notiz.txt'],
      ['Ordner/unterleer', 'R', 'ordner/unterleer'],
    ]);

    for (const line of lines) {
      const back = await undo({ paths: [line.file!], calls: line.calls });
      expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    }
    expect(await namesIn()).toEqual(['leer', 'ordner']);
    expect(await namesIn('ordner')).toEqual(['notiz.txt', 'unterleer']);
    expect(await fs.readFile(chat.at('ordner/notiz.txt'), 'utf8')).toBe('im Ordner\n');
    expect((await changed()).files).toEqual([]);

    for (const line of await talk()) {
      const again = await undo({ paths: [line.file!], calls: [line.back!] });
      expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    }
    expect(await namesIn()).toEqual(['Leer', 'Ordner']);
    expect(await namesIn('Ordner')).toEqual(['notiz.txt', 'unterleer']);
    expect(await fs.readFile(chat.at('Ordner/notiz.txt'), 'utf8')).toBe('im Ordner\n');
  }));

itWithRealShell('pairs a capital-letter rename with a text change in the same step, for a file and for a folder', () =>
  onEachDisk(async ({ chat, changed, steps, undo, talk, namesIn }) => {
    await chat.write('notiz.txt', 'alt\n');
    await chat.write('ordner/brief.txt', 'Entwurf\n');

    await chat.runs("mv notiz.txt Notiz.txt && printf 'neu\\n' > Notiz.txt");
    await chat.runs("mv ordner ordner-zwischen && mv ordner-zwischen Ordner && mv Ordner/brief.txt Ordner/Brief.txt && printf 'Fertig\\n' > Ordner/Brief.txt");

    expect(await namesIn()).toEqual(['Notiz.txt', 'Ordner']);
    expect(await namesIn('Ordner')).toEqual(['Brief.txt']);
    expect((await changed()).files.map(({ shown, kind, from, added, removed, isChangedSince }) => [shown, kind, from, added, removed, isChangedSince]).sort()).toEqual([
      ['Notiz.txt', 'moved', 'notiz.txt', 1, 1, false],
      ['Ordner/Brief.txt', 'moved', 'ordner/brief.txt', 1, 1, false],
    ]);
    expect(await steps('Notiz.txt')).toMatchObject([{
      kind: 'moved',
      from: 'notiz.txt',
      added: 1,
      removed: 1,
      lines: [expect.objectContaining({ kind: 'removed', text: 'alt' }), expect.objectContaining({ kind: 'added', text: 'neu' })],
    }]);

    const lines = await talk();
    expect(lines.map(({ path: p, status, from }) => [p, status, from]).sort()).toEqual([
      ['Notiz.txt', 'R', 'notiz.txt'],
      ['Ordner/Brief.txt', 'R', 'ordner/brief.txt'],
    ]);

    for (const line of lines) {
      const back = await undo({ paths: [line.file!], calls: line.calls });
      expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    }
    expect(await namesIn()).toEqual(['notiz.txt', 'ordner']);
    expect(await namesIn('ordner')).toEqual(['brief.txt']);
    expect(await fs.readFile(chat.at('notiz.txt'), 'utf8')).toBe('alt\n');
    expect(await fs.readFile(chat.at('ordner/brief.txt'), 'utf8')).toBe('Entwurf\n');

    for (const line of await talk()) {
      const again = await undo({ paths: [line.file!], calls: [line.back!] });
      expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    }
    expect(await namesIn()).toEqual(['Notiz.txt', 'Ordner']);
    expect(await namesIn('Ordner')).toEqual(['Brief.txt']);
    expect(await fs.readFile(chat.at('Notiz.txt'), 'utf8')).toBe('neu\n');
    expect(await fs.readFile(chat.at('Ordner/Brief.txt'), 'utf8')).toBe('Fertig\n');
  }));

it('brings nested folder and file capital-letter renames back across restarts too', () =>
  onEachDisk(async ({ chat, changed, undo, talk, namesIn, restart }) => {
    await chat.write('ordner/unter/notiz.txt', 'tief unten\n');
    await chat.calls('filesystem', 'move', { source: 'ordner/unter', destination: 'ordner/Unter' });
    await chat.calls('filesystem', 'move', { source: 'ordner', destination: 'Ordner' });
    await chat.calls('filesystem', 'move', { source: 'Ordner/Unter/notiz.txt', destination: 'Ordner/Unter/Notiz.txt' });

    await restart();
    expect((await changed()).files).toMatchObject([
      { shown: 'Ordner/Unter/Notiz.txt', kind: 'moved', from: 'ordner/unter/notiz.txt', canComeBack: true },
    ]);
    const [line] = await talk();
    expect(line).toMatchObject({ path: 'Ordner/Unter/Notiz.txt', status: 'R', from: 'ordner/unter/notiz.txt' });

    const back = await undo({ paths: [line.file!], calls: line.calls });
    expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['ordner']);
    expect(await namesIn('ordner')).toEqual(['unter']);
    expect(await namesIn('ordner/unter')).toEqual(['notiz.txt']);
    expect(await fs.readFile(chat.at('ordner/unter/notiz.txt'), 'utf8')).toBe('tief unten\n');
    expect(await talk()).toMatchObject([{ path: 'Ordner/Unter/Notiz.txt', from: 'ordner/unter/notiz.txt', back: back.id }]);

    await restart();
    const [undone] = await talk();
    const again = await undo({ paths: [undone.file!], calls: [undone.back!] });
    expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn()).toEqual(['Ordner']);
    expect(await namesIn('Ordner')).toEqual(['Unter']);
    expect(await namesIn('Ordner/Unter')).toEqual(['Notiz.txt']);
    expect(await fs.readFile(chat.at('Ordner/Unter/Notiz.txt'), 'utf8')).toBe('tief unten\n');
    expect(await talk()).toMatchObject([{ path: 'Ordner/Unter/Notiz.txt', status: 'R', from: 'ordner/unter/notiz.txt', calls: line.calls }]);
    expect((await talk())[0]).not.toHaveProperty('back');
  }));

itWithRealShell('keeps files a person added inside a capital-renamed folder across Undo and Redo, and restores older chats without folder rows', () =>
  onEachDisk(async ({ chat, collides, undo, talk, namesIn }) => {
    await chat.write('ordner/notiz.txt', 'im Ordner\n');
    await chat.calls('filesystem', 'move', { source: 'ordner', destination: 'Ordner' });
    await chat.write('Ordner/eigenes.txt', 'von Lena dazu\n');

    const back = await undo({ paths: [chat.at('Ordner/notiz.txt')] });
    expect(back.files.every(f => f.outcome === 'back')).toBe(true);
    const whereEigenes = collides ? 'ordner/eigenes.txt' : 'Ordner/eigenes.txt';
    expect(await fs.readFile(chat.at(whereEigenes), 'utf8')).toBe('von Lena dazu\n');
    expect(await fs.readFile(chat.at('ordner/notiz.txt'), 'utf8')).toBe('im Ordner\n');

    const again = await undo({ calls: [back.id] });
    expect(again.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await fs.readFile(chat.at('Ordner/eigenes.txt'), 'utf8')).toBe('von Lena dazu\n');
    expect(await fs.readFile(chat.at('Ordner/notiz.txt'), 'utf8')).toBe('im Ordner\n');

    await chat.write('Alt/Tief/Brief.txt', 'aus 3.51\n');
    const bytes = new TextEncoder().encode('aus 3.51\n');
    const adopted = await askEarlierFiles('adopt', {
      call: { chat: chat.id, conversation: chat.id, toolCall: 'old-move', tool: 'move' },
      at: Date.now() - 1000,
      files: [
        { path: chat.at('alt/tief/brief.txt'), was: { data: bytes, mode: 0o644 }, now: null },
        { path: chat.at('Alt/Tief/Brief.txt'), was: null, now: { data: bytes, mode: 0o644 } },
      ],
    });
    const adoptedBack = await undo({ calls: [adopted] });
    expect(adoptedBack.files.every(f => f.outcome === 'back')).toBe(true);
    expect(await namesIn('alt')).toEqual(['tief']);
    expect(await namesIn('alt/tief')).toEqual(['brief.txt']);
    expect(await fs.readFile(chat.at('alt/tief/brief.txt'), 'utf8')).toBe('aus 3.51\n');

    if (!collides) {
      await chat.write('stamm.txt', 'geteilt\n');
      await chat.runs('mv stamm.txt stamm-kopie.txt && ln stamm-kopie.txt Stamm.txt');
      const linkCalls = (await talk()).find(f => f.path === 'Stamm.txt')!.calls;
      const unlinked = await undo({ calls: linkCalls });
      expect(unlinked.files.every(f => f.outcome === 'back')).toBe(true);
      expect(await namesIn()).not.toContain('Stamm.txt');
      expect(await namesIn()).not.toContain('stamm-kopie.txt');
      expect(await fs.readFile(chat.at('stamm.txt'), 'utf8')).toBe('geteilt\n');
    }
  }));

it('keeps the person’s own edit after a capital-letter rename and puts the earlier file beside it when kept', () =>
  onEachDisk(async ({ chat, collides, changed, undo }) => {
    await chat.write('nur-verschoben.txt', 'vorher\n');
    await chat.calls('filesystem', 'move', { source: 'nur-verschoben.txt', destination: 'Nur-verschoben.txt' });
    await fs.writeFile(chat.at('Nur-verschoben.txt'), 'von Lena überschrieben\n');
    await undo({ paths: [chat.at('Nur-verschoben.txt')] });
    expect(await fs.readFile(chat.at('Nur-verschoben.txt'), 'utf8')).toBe('von Lena überschrieben\n');

    await chat.write('notiz.txt', 'ganz alt\n');
    await chat.calls('filesystem', 'write_file', { path: 'notiz.txt', content: 'vorher\n', overwrite: true });
    await chat.calls('filesystem', 'move', { source: 'notiz.txt', destination: 'Notiz.txt' });
    await fs.writeFile(chat.at('Notiz.txt'), 'von Lena geändert\n');

    expect((await changed()).files.find(f => f.shown === 'Notiz.txt')).toMatchObject({
      shown: 'Notiz.txt', kind: 'moved', from: 'notiz.txt', isChangedSince: true,
    });
    const back = await undo({ paths: [chat.at('Notiz.txt')] });
    const outcomes = Object.fromEntries(back.files.map(f => [f.shown, f]));
    expect(outcomes['Notiz.txt']?.outcome).toBe('stays');
    if (collides) {
      expect(outcomes['notiz.txt']).toMatchObject({
        outcome: 'beside',
        beside: expect.stringMatching(/^notiz \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/),
      });
      expect(await fs.readFile(chat.at('Notiz.txt'), 'utf8')).toBe('von Lena geändert\n');
      expect(await fs.readFile(chat.at(outcomes['notiz.txt'].beside!), 'utf8')).toBe('ganz alt\n');
    } else {
      expect(outcomes['notiz.txt']?.outcome).toBe('back');
      expect(await fs.readFile(chat.at('Notiz.txt'), 'utf8')).toBe('von Lena geändert\n');
      expect(await fs.readFile(chat.at('notiz.txt'), 'utf8')).toBe('ganz alt\n');
    }
  }));
