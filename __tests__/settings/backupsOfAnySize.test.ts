import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NextRequest } from 'next/server';
import JSZip from 'jszip';
import { GET as LIST, POST as START } from '@/app/api/backups/route';
import { DELETE as REMOVE, POST as RETRY } from '@/app/api/backups/[backupId]/route';
import { GET as DOWNLOAD } from '@/app/api/backups/[backupId]/file/route';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { resumeInterruptedBackups, retryBackup } from '@/backend/services/backups';
import { openResumableZip } from '@/backend/services/backups/resumableZip';
import { writeBackup } from '@/backend/services/backups/writeBackup';
import { captureRuntimeChildIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { deleteRunResources, getRunResourceLocalPath, runResourceFiles, writeRunResource } from '@/backend/services/runResources';
import { receiveUpload, uploadPath } from '@/backend/services/uploads';
import { deleteWorkspace, deleteWorkspaceForGood } from '@/backend/services/workspace/workspaceDeletion';
import type { BackupJob } from '@/shared/types/backup';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, saveChat, says } from '../helpers/chatOnDisk';
import { placeForLargeFiles } from '../helpers/placeForLargeFiles';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));

const MB = 1024 ** 2;
const host = globalThis as typeof globalThis & { __flujoLastingJobs?: Map<string, Map<string, { job: BackupJob; stop: AbortController; ended: Promise<void> }>> };
const atWork = () => host.__flujoLastingJobs!.get('backups')!;

describe('backups of any size', () => {
  let root: string;
  let before: string | undefined;
  let workspace = 'default-workspace';

  beforeEach(async () => {
    before = process.env.FLUJO_DATA_DIR;
    root = await fs.mkdtemp(path.join(await placeForLargeFiles(3500 * MB), 'flujo-backups-'));
    process.env.FLUJO_DATA_DIR = root;
    workspace = 'default-workspace';
    keepLogsNextToChats();
  });
  afterEach(async () => {
    for (const { stop, ended } of atWork().values()) { stop.abort(); await ended; }
    jest.restoreAllMocks();
    await saveIndexesNow();
    process.env.FLUJO_DATA_DIR = before;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
    const [large] = await runResourceFiles('c-large');
    const stat = fs.stat.bind(fs);
    let interrupt!: () => void;
    const interrupted = new Promise<void>(resolve => { interrupt = resolve; });
    const lastFile = jest.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
      if (args[0] === large.file) await interrupted;
      return stat(...args);
    }) as typeof fs.stat);
    const { id } = await start({ selections: ['chatHistory'] });
    const journal = path.join(getWorkspaceDataDir(), 'backups', id, 'journal.jsonl');
    await waitUntil(async () => (await fs.readFile(journal, 'utf8').catch(() => '')).includes('run-resources/b-large'));
    expect((await list())[0]).toMatchObject({ state: 'running' });

    const [work] = atWork().values();
    work.stop.abort();
    interrupt();
    await work.ended;
    lastFile.mockRestore();
    await fs.appendFile(archiveOf(id), Buffer.alloc(MB, 'half a file'));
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
      const [restoredLarge] = await runResourceFiles('b-large');
      expect((await fs.stat(restoredLarge.file!)).size).toBe(2200 * MB);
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

  it('tries a quota-limited disk again without waiting for the volume free count to change', async () => {
    await addAndSave(newChat('talk'), [says('m-1')]);
    const open = fs.open.bind(fs);
    let quotaFailures = 1;
    jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      if (quotaFailures > 0 && String(args[0]).endsWith('archive.zip')) {
        quotaFailures -= 1;
        throw Object.assign(new Error('quota full'), { code: 'EDQUOT' });
      }
      return open(...args);
    });

    const { id } = await start({ selections: ['chatHistory'] });
    expect((await reached(id, 'disk-full')).missingBytes).toBeUndefined();
    expect(await finished(id)).toMatchObject({ state: 'finished' });
  }, 60_000);

  describe('on a small disk', () => {
    /** What is free is this much, less what the backup or the chats it brings back take. */
    let room: number;
    /** How far the job was at each look at the free room. */
    let looks: number[];
    const sizeOf = async (file: string) => (await fs.stat(file).catch(() => undefined))?.size ?? 0;
    async function sizeOfFiles(folder: string): Promise<number> {
      const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
      const sizes = await Promise.all(entries.map(entry => (entry.isDirectory() ? sizeOfFiles : sizeOf)(path.join(folder, entry.name))));
      return sizes.reduce((sum, size) => sum + size, 0);
    }
    beforeEach(() => {
      looks = [];
      const statfs = fs.statfs.bind(fs);
      jest.spyOn(fs, 'statfs').mockImplementation((async (...args: Parameters<typeof fs.statfs>) => {
        const [made] = await list();
        looks.push(made?.bytesDone ?? 0);
        const taken = !made ? 0 : made.kind === 'backup' ? await sizeOf(archiveOf(made.id)) : await sizeOfFiles(path.join(getWorkspaceDataDir(), 'db', 'run-resources'));
        return { ...await statfs(...args), bsize: 1, bavail: Math.max(0, room - taken) };
      }) as never);
    });
    const talk = (id: string) => addAndSave(newChat(id), Array.from({ length: 200 }, (_, index) =>
      says(`${id}-${index}`, Array.from({ length: 2_000 }, (_word, word) => `word ${(index * 31 + word * 7) % 9_000}`).join(' '))));
    const picture = (id: string, bytes: number) => writeRunResource({
      conversationId: id, name: `${id}.png`, mimeType: 'image/png', kind: 'blob', data: { base64: randomBytes(bytes).toString('base64') }, producedBy: { source: 'user-input' },
    });
    const statesOf = async (id: string) => {
      const seen = new Set<string>();
      await waitUntil(async () => {
        const job = (await list()).find(entry => entry.id === id)!;
        seen.add(job.state);
        return job.state === 'finished' || job.state === 'disk-full';
      });
      return [...seen];
    };

    it.each([
      ['chats alone', async () => { await talk('b-talk'); }, 0],
      ['a picture first and chats after it', async () => { await picture('a-picture', 2 * MB); await talk('b-talk'); }, 2 * MB],
    ])('backs up %s when the packed file fits, not only when the chats would fit unpacked', async (_what, prepare, pictures) => {
      await prepare();
      await addAndSave(newChat('a-picture'), [says('look')]);
      room = pictures + 1.5 * MB;
      const { id } = await start({ selections: ['chatHistory'] });
      expect(await statesOf(id)).not.toContain('disk-full');
      const made = await finished(id);
      expect(made).toMatchObject({ state: 'finished', leftOut: [] });
      expect(made.bytesTotal - pictures).toBeGreaterThan(2.5 * MB);
      expect(made).not.toHaveProperty('roomToCome');
    });

    it('stops copying a large file when the disk fills up meanwhile, says how much is missing and goes on when there is room', async () => {
      await chatWithFile('large', 2200 * MB);
      room = 2300 * MB;
      const { id } = await start({ selections: ['chatHistory'] });
      await waitUntil(() => looks.length > 0);
      room = 100;
      expect((await reached(id, 'disk-full', 'finished')).state).toBe('disk-full');
      expect((await list())[0].missingBytes).toBeGreaterThan(0);
      room = 2300 * MB;
      expect(await finished(id)).toMatchObject({ state: 'finished', leftOut: [] });
    }, 120_000);

    const KB = 1024;
    async function threePictures() {
      for (const id of ['a', 'b', 'c']) {
        await addAndSave(newChat(id), [says(`${id}-1`)]);
        await picture(id, 4 * MB);
      }
    }
    /** Holds the job once its journal names this entry. Until then every look at the clock finds a second gone, and once more after it. */
    function holdAt(entry: string) {
      let isThere!: () => void, goOn!: () => void;
      const reachedIt = new Promise<void>(resolve => { isThere = resolve; });
      const held = new Promise<void>(resolve => { goOn = resolve; });
      const append = fs.appendFile.bind(fs);
      const now = Date.now;
      let ahead = 0;
      let step = 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now() + (ahead += step));
      const spy = jest.spyOn(fs, 'appendFile').mockImplementation((async (...args: Parameters<typeof fs.appendFile>) => {
        await append(...args);
        if (!String(args[0]).endsWith('journal.jsonl') || !String(args[1]).includes(entry)) return;
        spy.mockRestore();
        step = 0;
        isThere();
        await held;
        ahead += 1_000;
      }) as typeof fs.appendFile);
      return { reachedIt, goOn };
    }
    async function interruptedAt(entry: string, body: unknown): Promise<string> {
      const { reachedIt, goOn } = holdAt(entry);
      const { id } = await start(body);
      await reachedIt;
      const [work] = atWork().values();
      work.stop.abort();
      goOn();
      await work.ended;
      looks = [];
      return id;
    }

    it('goes on after an interruption with room for the rest only, and starts where it was', async () => {
      await threePictures();
      room = 100 * MB;
      const id = await interruptedAt('run-resources/b/', { selections: ['chatHistory'] });
      room = 12.5 * MB;
      expect(await resumeInterruptedBackups()).toEqual({ resumed: 1 });
      expect(await statesOf(id)).not.toContain('disk-full');
      expect(looks[0]).toBeGreaterThan(8 * MB);
      expect(await finished(id)).toMatchObject({ state: 'finished', leftOut: [] });
    });

    it('goes on once the room is back that something else took for a moment', async () => {
      await threePictures();
      room = 100 * MB;
      const { reachedIt, goOn } = holdAt('run-resources/b/');
      const { id } = await start({ selections: ['chatHistory'] });
      await reachedIt;
      room = 0;
      goOn();
      const { missingBytes } = await reached(id, 'disk-full');
      expect(missingBytes).toBeGreaterThan(4 * MB - 10 * KB);
      expect(missingBytes).toBeLessThan(8 * MB);
      room = 12.5 * MB;
      expect(await finished(id)).toMatchObject({ state: 'finished', leftOut: [] });
    }, 60_000);

    it('brings the rest back after an interruption with room for the rest only, and starts where it was', async () => {
      await threePictures();
      room = 100 * MB;
      const source = archiveOf((await finished((await start({ selections: ['chatHistory'] })).id)).id);
      workspace = 'elsewhere';
      await runWithWorkspace('elsewhere', async () => {
        await fs.mkdir(getWorkspaceDataDir(), { recursive: true });
        const uploadId = randomUUID();
        await receiveUpload(uploadId, new Blob(['']).stream());
        await fs.copyFile(source, uploadPath(uploadId));
        const id = await interruptedAt('run-resources/b/', { selections: ['chatHistory'], from: { uploadId, fileName: 'mine.zip' } });
        room = 12.5 * MB;
        expect(await resumeInterruptedBackups()).toEqual({ resumed: 1 });
        expect(await statesOf(id)).not.toContain('disk-full');
        expect(looks[0]).toBeGreaterThan(8 * MB);
        expect(await finished(id)).toMatchObject({ restore: { status: 'complete' }, leftOut: [] });
        for (const chat of ['a', 'b', 'c']) expect(await sizeOf((await runResourceFiles(chat))[0].file!)).toBe(4 * MB);
      });
    }, 60_000);

    it('needs no room to bring back what is still here', async () => {
      await threePictures();
      room = 100 * MB;
      const made = await finished((await start({ selections: ['chatHistory'] })).id);
      room = 13 * MB;
      const { id } = await start({ selections: ['chatHistory'], from: { backupId: made.id } });
      expect(await statesOf(id)).not.toContain('disk-full');
      expect(await finished(id)).toMatchObject({ restore: { status: 'complete' } });
    });

    it('waits for more room than there is when the disk was full although the rest seemed to fit', async () => {
      await addAndSave(newChat('talk'), [says('m-1')]);
      room = 10 * MB;
      const open = fs.open.bind(fs);
      let isFull = true;
      jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
        if (isFull && String(args[0]).endsWith('archive.zip')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        return open(...args);
      });
      const { id } = await start({ selections: ['chatHistory'] });
      expect((await reached(id, 'disk-full')).missingBytes).toBeGreaterThan(MB / 2);
      isFull = false;
      room = 12 * MB;
      expect(await finished(id)).toMatchObject({ state: 'finished' });
    }, 60_000);
  });

  it('names a file that is gone and keeps the rest', async () => {
    await chatWithFile('incomplete', 10);
    await fs.rm((await runResourceFiles('incomplete'))[0].file!);
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    expect(made).toMatchObject({ backup: { status: 'partial' }, leftOut: [{ name: 'incomplete.bin', chat: 'incomplete', reason: 'missing' }] });

    const restored = await finished((await start({ selections: ['chatHistory'], from: { backupId: made.id } })).id);
    expect(restored.restore).toMatchObject({ status: 'partial' });
    expect(restored.restore).not.toHaveProperty('retryHelps');
    await expect(fs.access(archiveOf(restored.id))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('brings back a file that the chat still names and that is gone', async () => {
    await chatWithFile('kept', 10);
    await chatWithFile('lost', 10);
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    const [[kept], [lost]] = await Promise.all(['kept', 'lost'].map(runResourceFiles));
    const content = await fs.readFile(lost.file!);
    await fs.rm(lost.file!);
    const { ino } = await fs.stat(kept.file!);
    const restored = await finished((await start({ selections: ['chatHistory'], from: { backupId: made.id } })).id);
    expect(restored).toMatchObject({ restore: { status: 'complete' }, leftOut: [] });
    expect(await fs.readFile(lost.file!)).toEqual(content);
    expect((await fs.stat(kept.file!)).ino).toBe(ino);
    expect(await runResourceFiles('lost')).toHaveLength(1);
  });

  it('writes the list of a chat with thousands of files a few times, not once for each, and loses none after an interruption', async () => {
    await chatWithFile('template', 10);
    const [{ entry }] = await runResourceFiles('template');
    await addAndSave(newChat('many'), [says('many-1')]);
    const folder = path.join(getWorkspaceDataDir(), 'db', 'run-resources', 'many');
    await fs.mkdir(folder, { recursive: true });
    const entries = Array.from({ length: 2_000 }, () => randomUUID()).map(id => ({ ...entry, id, size: id.length, conversationId: 'many', uri: `flujo://run/many/${id}` }));
    await Promise.all(entries.map(({ id }) => fs.writeFile(path.join(folder, `${id}.dat`), id)));
    await fs.writeFile(path.join(folder, 'index.json'), JSON.stringify(entries));
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    expect(made).toMatchObject({ state: 'finished', leftOut: [] });

    await fs.rm(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await runWithWorkspace(workspace, () => deleteRunResources('many'));
    let lists = 0;
    const rename = fs.rename.bind(fs);
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === path.join(folder, 'index.json')) lists += 1;
      await rename(from, to);
    });
    const { id } = await start({ selections: ['chatHistory'], from: { backupId: made.id } });
    const journal = path.join(getWorkspaceDataDir(), 'backups', id, 'journal.jsonl');
    await waitUntil(async () => (await fs.readFile(journal, 'utf8').catch(() => '')).split('run-resources/many/').length > 500);
    const [work] = atWork().values();
    work.stop.abort();
    await work.ended;
    await resumeInterruptedBackups();
    expect(await finished(id)).toMatchObject({ restore: { status: 'complete' }, leftOut: [] });
    expect(lists).toBeLessThan(20);
    const files = await runResourceFiles('many');
    expect(files.map(({ entry: { id: file } }) => file).sort()).toEqual(entries.map(({ id: file }) => file).sort());
    for (const { entry: { id: file }, file: name } of files) expect(await fs.readFile(name!, 'utf8')).toBe(file);
  }, 300_000);

  it('names only what is not in it when an earlier try could not read something', async () => {
    await chatWithFile('chat', 10);
    const target = await openResumableZip(path.join(root, 'made.zip'), path.join(root, 'made.jsonl'));
    try {
      const earlier = { selection: 'chatHistory', reason: 'unreadable' } as const;
      const gone = { ...earlier, name: 'gone.bin', chat: 'chat' };
      const leftOut = [{ ...earlier, name: 'chat' }, { ...earlier, name: 'chat.bin', chat: 'chat' }, gone];
      expect((await writeBackup({ zip: target.zip, selections: ['chatHistory'], leftOut })).leftOut).toEqual([gone]);
    } finally { await target.close(); }
  });

  it('goes on after the last entry that is still wanted, also when it is interrupted again', async () => {
    const files = [path.join(root, 'made.zip'), path.join(root, 'made.jsonl')] as const;
    const first = await openResumableZip(...files);
    for (const name of ['a', 'b', 'c']) await first.zip.file(name, Buffer.from(`content of ${name}`));
    await first.keep();
    await first.dropFrom('b');
    await first.zip.file('d', Buffer.from('content of d, longer than what was there'));
    await first.close();
    const second = await openResumableZip(...files);
    expect(second.zip.names()).toEqual(['a']);
    await second.zip.file('e', Buffer.from('content of e'));
    const read: Buffer[] = [];
    for await (const chunk of second.read('e')) read.push(chunk);
    expect(Buffer.concat(read).toString()).toBe('content of e');
    await second.zip.finish();
    await second.close();
    expect(Object.keys((await JSZip.loadAsync(await fs.readFile(files[0]))).files)).toEqual(['a', 'e']);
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
    await addAndSave({ ...newChat('two'), title: 'Two weeks in Rome' }, [says('m-2')]);
    const made = await finished((await start({ selections: ['chatHistory'] })).id);
    const damaged = await fs.readFile(archiveOf(made.id));
    const name = 'storage/conversations/two.json';
    const inTwo = damaged.indexOf(name) + name.length + 20;
    damaged[inTwo] ^= 1;
    await fs.writeFile(archiveOf(made.id), damaged);

    const restoring = await start({ selections: ['chatHistory'], from: { backupId: made.id }, look: true });
    expect(await reached(restoring.id, 'review')).toMatchObject({ state: 'review' });
    await RETRY(request(`/api/backups/${restoring.id}`, 'POST', { confirmed: true }), params(restoring.id));
    const { id } = await finished(restoring.id);
    expect((await REMOVE(request(`/api/backups/${made.id}`, 'DELETE'), params(made.id))).status).toBe(204);
    const [restored] = await list();
    expect(restored).toMatchObject({ id, restore: { status: 'partial' }, leftOut: [{ name: 'Two weeks in Rome', reason: 'unreadable' }] });

    const one = (await loadConversationState('one'))!;
    await addAndSave(one, [says('later')]);
    damaged[inTwo] ^= 1;
    await fs.writeFile(archiveOf(id), damaged);
    await RETRY(request(`/api/backups/${id}`, 'POST'), params(id));
    expect(await reached(id, 'review', 'finished')).toMatchObject({
      state: 'finished', restore: { status: 'complete', selectionResults: { chatHistory: { restored: 2, failed: 0 } } },
    });
    await restartFlujo('one');
    expect((await loadConversationState('one'))!.messages.map(({ id: message }) => message)).toEqual(['m-1', 'later']);
  });

  it('names a damaged chat of an older backup by the title in the part that can still be read', async () => {
    const id = randomUUID();
    const name = `storage/conversations/${id}.json`;
    const older = new JSZip();
    older.file('backup-info.json', JSON.stringify({ version: '1.1', timestamp: new Date().toISOString(), selections: ['chatHistory'] }));
    older.file(name, JSON.stringify({ conversationId: id, title: '在罗马的“两周”，和朋友们一起看遍所有的喷泉、广场与教堂', messages: [{ ...says('m-1'), content: randomBytes(200_000).toString('base64') }] }));
    const bytes = await older.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    bytes.fill(0, bytes.indexOf(name) + 100_000, bytes.indexOf(name) + 100_200);
    const uploadId = randomUUID();
    await receiveUpload(uploadId, new Blob([Uint8Array.from(bytes)]).stream());
    const restored = await finished((await start({ selections: ['chatHistory'], from: { uploadId, fileName: 'older.zip' } })).id);
    expect(restored.leftOut).toEqual([{ selection: 'chatHistory', name: '在罗马的“两周”，和朋友们一起看遍所有的喷泉、广场与教堂', reason: 'unreadable' }]);
  });

  it('leaves a backup to the other FLUJO on this data folder that works on it, until that one is gone', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      await addAndSave(newChat('shared'), [says('m-1')]);
      const { id } = await finished((await start({ selections: ['chatHistory'] })).id);
      await atWork().values().next().value?.ended;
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

  it('stops what is at work in a workspace that is deleted', async () => {
    workspace = 'to-delete';
    await runWithWorkspace(workspace, async () => {
      await fs.mkdir(getWorkspaceDataDir(), { recursive: true });
      await chatWithFile('large', 2000 * MB);
      const { id } = await start({ selections: ['chatHistory'] });
      await reached(id, 'running');
    });
    await deleteWorkspace(workspace);
    await deleteWorkspaceForGood(workspace);
    expect(atWork().size).toBe(0);
    await expect(fs.access(getWorkspaceDataDir(workspace))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('starts once when it is asked twice at the same moment', async () => {
    await addAndSave(newChat('talk'), [says('m-1')]);
    const { id } = await finished((await start({ selections: ['chatHistory'] })).id);
    await atWork().values().next().value?.ended;
    const record = path.join(path.dirname(archiveOf(id)), 'job.json');
    await fs.writeFile(record, JSON.stringify({ ...JSON.parse(await fs.readFile(record, 'utf8')), state: 'failed' }));
    const read = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<string>;
    let reads = 0;
    let goOn = () => {};
    const bothRead = new Promise<void>(resolve => { goOn = resolve; });
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
      const text = await read(...args);
      if (args[0] === record) { if (++reads === 2) goOn(); await bothRead; }
      return text;
    }) as never);
    const starting = jest.spyOn(atWork(), 'set');
    await Promise.all([retryBackup(id), retryBackup(id)]);
    expect(starting).toHaveBeenCalledTimes(1);
    expect(await finished(id)).toMatchObject({ state: 'finished' });
  });

  it('lists a backup whose record is damaged, so that it can be removed', async () => {
    const id = randomUUID();
    await fs.mkdir(path.dirname(archiveOf(id)), { recursive: true });
    await fs.writeFile(path.join(path.dirname(archiveOf(id)), 'job.json'), '{ "id"');
    expect(await list()).toMatchObject([{ id, kind: 'backup', state: 'failed' }]);
    await REMOVE(request(`/api/backups/${id}`, 'DELETE'), params(id));
    expect(await list()).toEqual([]);
  });

  it('says why a file cannot be restored', async () => {
    const uploadId = randomUUID();
    await receiveUpload(uploadId, new Blob(['no backup at all']).stream());
    expect(await finished((await start({ selections: ['models'], from: { uploadId, fileName: 'x.zip' } })).id)).toMatchObject({ state: 'failed', error: 'invalid' });
    expect((await START(request('/api/backups', 'POST', { selections: ['models'], from: { uploadId } }))).status).toBe(404);
    expect((await START(request('/api/backups', 'POST', { selections: [] }))).status).toBe(400);
  });
});
