import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import JSZip from 'jszip';
import { GET as LIST, POST as START } from '@/app/api/backups/route';
import { DELETE as REMOVE, POST as RETRY } from '@/app/api/backups/[backupId]/route';
import { GET as DOWNLOAD } from '@/app/api/backups/[backupId]/file/route';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { resumeInterruptedBackups } from '@/backend/services/backups';
import { captureRuntimeChildIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { getRunResourceLocalPath, runResourceFiles, writeRunResource } from '@/backend/services/runResources';
import { receiveUpload, uploadPath } from '@/backend/services/uploads';
import type { BackupJob } from '@/shared/types/backup';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, saveChat, says } from '../helpers/chatOnDisk';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));

const MB = 1024 ** 2;
const host = globalThis as typeof globalThis & { __flujoBackupWork?: Map<string, { job: BackupJob; stop: AbortController; ended: Promise<void> }> };

describe('backups of any size', () => {
  let root: string;
  let before: string | undefined;
  let workspace = 'default-workspace';

  beforeEach(async () => {
    before = process.env.FLUJO_DATA_DIR;
    root = await fs.mkdtemp(path.join(tmpdir(), 'flujo-backups-'));
    process.env.FLUJO_DATA_DIR = root;
    workspace = 'default-workspace';
    keepLogsNextToChats();
  });
  afterEach(async () => {
    for (const { stop, ended } of host.__flujoBackupWork?.values() ?? []) { stop.abort(); await ended; }
    jest.restoreAllMocks();
    process.env.FLUJO_DATA_DIR = before;
    await fs.rm(root, { recursive: true, force: true });
  });

  const request = (route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:4200${route}?workspace=${workspace}`, {
      method, headers: { host: 'localhost:4200', 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const params = (backupId: string) => ({ params: Promise.resolve({ backupId }) });
  const list = async () => (await (await LIST(request('/api/backups'))).json()).backups as BackupJob[];
  async function start(body: unknown): Promise<BackupJob> {
    const response = await START(request('/api/backups', 'POST', body));
    expect(response.status).toBe(202);
    return (await response.json()).backup;
  }
  async function reached(id: string, ...states: BackupJob['state'][]): Promise<BackupJob> {
    let job: BackupJob | undefined;
    await waitUntil(async () => { job = (await list()).find(entry => entry.id === id); return !!job && states.includes(job.state); });
    return job!;
  }
  const finished = (id: string) => reached(id, 'finished', 'failed');
  const archiveOf = (id: string) => path.join(getWorkspaceDataDir(), 'backups', id, 'archive.zip');

  /** A chat with a file that only claims its size. */
  async function chatWithFile(id: string, bytes: number) {
    await addAndSave(newChat(id), [says(`${id}-1`)]);
    const uploadId = randomUUID();
    await receiveUpload(uploadId, new Blob([`file of ${id}`]).stream());
    await fs.truncate(uploadPath(uploadId), bytes);
    return writeRunResource({ conversationId: id, name: `${id}.bin`, kind: 'blob', data: { file: uploadPath(uploadId), id: uploadId }, producedBy: { source: 'user-input' } });
  }

  it('moves chats with their files and everything they show to another workspace', async () => {
    const chat = newChat('talk');
    await addAndSave(chat, [says('m-1'), says('m-2', 'line one\nline "two"'), says('m-3')]);
    await appendRawForState(chat, [{ type: 'message:removed', messageId: 'm-2' }]);
    chat.messages = chat.messages.filter(({ id }) => id !== 'm-2');
    await saveChat(chat);
    const resource = await writeRunResource({ conversationId: 'talk', name: 'notes.txt', mimeType: 'text/plain', kind: 'text', data: { text: 'the notes' }, producedBy: { source: 'user-input' } }) as { uri: string };
    await addAndSave(chat, [says('m-4', `see ${resource.uri}`)]);

    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    expect(made).toMatchObject({ state: 'finished', backup: { status: 'complete' }, leftOut: [], bytesDone: made.bytesTotal });

    const answer = await DOWNLOAD(request(`/api/backups/${made.id}/file`), params(made.id));
    const bytes = Buffer.from(await answer.arrayBuffer());
    expect(bytes).toHaveLength(made.size!);
    const zip = await JSZip.loadAsync(bytes);
    expect(JSON.parse(await zip.file('storage/conversations/talk.json')!.async('string')).messages.map(({ id }: { id: string }) => id)).toEqual(['m-1', 'm-3', 'm-4']);

    workspace = 'elsewhere';
    await runWithWorkspace('elsewhere', async () => {
      keepLogsNextToChats();
      await fs.mkdir(getWorkspaceDataDir(), { recursive: true });
      const uploadId = randomUUID();
      await receiveUpload(uploadId, new Blob([bytes]).stream());
      const restored = await finished((await start({ selections: ['chatHistory'], from: { uploadId, fileName: 'mine.zip' } })).id);
      expect(restored).toMatchObject({ kind: 'restore', fileName: 'mine.zip', restore: { status: 'complete', selectionResults: { chatHistory: { restored: 1, failed: 0 } } } });
      await expect(fs.access(archiveOf(restored.id))).rejects.toMatchObject({ code: 'ENOENT' });

      await restartFlujo('talk');
      const state = (await loadConversationState('talk'))!;
      expect(state.messages.map(({ id }) => id)).toEqual(['m-1', 'm-3', 'm-4']);
      expect(shownMessages(state).map(({ id, content, outOfContext }) => [id, content, outOfContext])).toEqual([
        ['m-1', 'text of m-1', undefined], ['m-2', 'line one\nline "two"', true], ['m-3', 'text of m-3', undefined], ['m-4', `see ${resource.uri}`, undefined],
      ]);
      expect(await fs.readFile((await getRunResourceLocalPath(resource.uri))!, 'utf8')).toBe('the notes');
    });
  });

  it('goes on where it was after an interruption, with files larger than any buffer', async () => {
    await chatWithFile('a-small', 1000);
    await chatWithFile('b-large', 2200 * MB);
    await chatWithFile('c-large', 700 * MB);
    const { id } = await start({ selections: ['chatHistory'] });
    const journal = path.join(getWorkspaceDataDir(), 'backups', id, 'journal.jsonl');
    await waitUntil(async () => (await fs.readFile(journal, 'utf8').catch(() => '')).includes('run-resources/b-large'));
    expect((await list())[0]).toMatchObject({ state: 'running' });

    const [work] = host.__flujoBackupWork!.values();
    work.stop.abort();
    await work.ended;
    const [small] = await runResourceFiles('a-small');
    await fs.rm(small.file!);
    expect(await resumeInterruptedBackups()).toEqual({ resumed: 1 });

    const made = await finished(id);
    expect(made).toMatchObject({ state: 'finished', backup: { status: 'complete' }, leftOut: [] });
    expect(made.bytesTotal).toBeGreaterThan(2900 * MB);

    workspace = 'elsewhere';
    await runWithWorkspace('elsewhere', () => fs.mkdir(getWorkspaceDataDir(), { recursive: true }));
    const uploadId = randomUUID();
    const source = archiveOf(id);
    await runWithWorkspace('elsewhere', async () => {
      await receiveUpload(uploadId, new Blob(['']).stream());
      await fs.copyFile(source, uploadPath(uploadId));
      const restored = await finished((await start({ selections: ['chatHistory'], from: { uploadId, fileName: 'mine.zip' } })).id);
      expect(restored.restore).toMatchObject({ status: 'complete', selectionResults: { chatHistory: { restored: 3 } } });
      const [large] = await runResourceFiles('b-large');
      expect((await fs.stat(large.file!)).size).toBe(2200 * MB);
    });
  }, 300_000);

  it('waits while the disk is full and goes on by itself', async () => {
    await chatWithFile('waiting', 5 * MB);
    const statfs = fs.statfs.bind(fs);
    let full = true;
    jest.spyOn(fs, 'statfs').mockImplementation((async (...args: Parameters<typeof fs.statfs>) => {
      const stats = await statfs(...args);
      return full ? { ...stats, bsize: 4096, bavail: 256 } : stats;
    }) as never);
    const { id } = await start({ selections: ['chatHistory'] });
    expect((await reached(id, 'disk-full')).missingBytes).toBeGreaterThan(4 * MB);
    full = false;
    expect(await finished(id)).toMatchObject({ state: 'finished', leftOut: [] });
  }, 60_000);

  it('names a file that is gone and keeps the rest', async () => {
    await chatWithFile('incomplete', 10);
    await fs.rm((await runResourceFiles('incomplete'))[0].file!);
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    expect(made).toMatchObject({ backup: { status: 'partial' }, leftOut: [{ name: 'incomplete.bin', chat: 'incomplete', reason: 'missing' }] });
  });

  it('downloads the rest of a file whose download broke off', async () => {
    await addAndSave(newChat('talk'), [says('m-1')]);
    const { id, size } = await finished((await start({ selections: ['chatHistory'] })).id);
    const whole = await DOWNLOAD(request(`/api/backups/${id}/file`), params(id));
    const bytes = Buffer.from(await whole.arrayBuffer());
    const rest = await DOWNLOAD(request(`/api/backups/${id}/file`, 'GET', undefined, { range: 'bytes=100-', 'if-range': whole.headers.get('etag')! }), params(id));
    expect(rest.status).toBe(206);
    expect(rest.headers.get('content-range')).toBe(`bytes 100-${size! - 1}/${size}`);
    expect(Buffer.from(await rest.arrayBuffer())).toEqual(bytes.subarray(100));
  });

  it('restores from a kept backup, which may be deleted meanwhile, and tries only what failed again', async () => {
    await addAndSave(newChat('one'), [says('m-1')]);
    await addAndSave(newChat('two'), [says('m-2')]);
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    const damaged = await fs.readFile(archiveOf(made.id));
    const name = 'storage/conversations/two.json';
    const inTwo = damaged.indexOf(name) + name.length + 20;
    damaged[inTwo] ^= 1;
    await fs.writeFile(archiveOf(made.id), damaged);

    const { id } = await finished((await start({ selections: ['chatHistory'], from: { backupId: made.id } })).id);
    expect((await REMOVE(request(`/api/backups/${made.id}`, 'DELETE'), params(made.id))).status).toBe(204);
    const [restored] = await list();
    expect(restored).toMatchObject({ id, restore: { status: 'partial' }, leftOut: [{ name: 'two', reason: 'unreadable' }] });

    const one = (await loadConversationState('one'))!;
    await addAndSave(one, [says('later')]);
    damaged[inTwo] ^= 1;
    await fs.writeFile(archiveOf(id), damaged);
    await RETRY(request(`/api/backups/${id}`, 'POST'), params(id));
    expect(await finished(id)).toMatchObject({ restore: { status: 'complete', selectionResults: { chatHistory: { restored: 2, failed: 0 } } } });
    await restartFlujo('one');
    expect((await loadConversationState('one'))!.messages.map(({ id: message }) => message)).toEqual(['m-1', 'later']);
  });

  it('leaves a backup to the other FLUJO on this data folder that works on it, until that one is gone', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await addAndSave(newChat('shared'), [says('m-1')]);
      const { id } = await finished((await start({ selections: ['chatHistory'] })).id);
      await host.__flujoBackupWork!.values().next().value?.ended;
      const record = path.join(path.dirname(archiveOf(id)), 'job.json');
      const worker = await captureRuntimeChildIdentity(other.pid!);
      await fs.writeFile(record, JSON.stringify({ ...JSON.parse(await fs.readFile(record, 'utf8')), state: 'running', worker }));
      const before = await fs.readFile(archiveOf(id));

      expect(await resumeInterruptedBackups()).toEqual({ resumed: 0 });
      expect(await fs.readFile(archiveOf(id))).toEqual(before);
      expect((await list())[0]).toMatchObject({ state: 'running' });
      expect((await list())[0]).not.toHaveProperty('worker');

      const gone = once(other, 'exit');
      other.kill();
      await gone;
      await waitUntil(async () => (await resumeInterruptedBackups()).resumed === 1);
      expect(await finished(id)).toMatchObject({ state: 'finished', backup: { status: 'complete' } });
    } finally { other.kill(); }
  });

  it('stops and removes a backup that is at work', async () => {
    await chatWithFile('removed', 2000 * MB);
    const { id } = await start({ selections: ['chatHistory'] });
    await reached(id, 'running');
    await REMOVE(request(`/api/backups/${id}`, 'DELETE'), params(id));
    expect(await list()).toEqual([]);
    await expect(fs.access(path.dirname(archiveOf(id)))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('says why a file cannot be restored', async () => {
    const uploadId = randomUUID();
    await receiveUpload(uploadId, new Blob(['no backup at all']).stream());
    expect(await finished((await start({ selections: ['models'], from: { uploadId, fileName: 'x.zip' } })).id)).toMatchObject({ state: 'failed', error: 'invalid' });
    expect((await START(request('/api/backups', 'POST', { selections: ['models'], from: { uploadId } }))).status).toBe(404);
    expect((await START(request('/api/backups', 'POST', { selections: [] }))).status).toBe(400);
  });
});
