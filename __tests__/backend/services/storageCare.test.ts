import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { archiveModelDispatch } from '@/backend/execution/flow/modelTurnArchive';
import { packModelTurns } from '@/backend/execution/flow/modelTurnPacking';
import { saveWorkflowRun, workflowRunIndex, type WorkflowRunRecord } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { readRunResource, writeRunResource } from '@/backend/services/runResources';
import { storageUsage, tidyUp, tidyUpWhenDiskIsShort } from '@/backend/services/storageCare';
import { createTask, getTask, patchTask } from '@/backend/services/subflowTasks';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { saveIndexesNow } from '@/utils/storage/folderIndex';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

const DAY = 24 * 60 * 60 * 1_000;
const GB = 1024 ** 3;

describe('what is stored', () => {
  const previous = process.env.FLUJO_DATA_DIR;
  let dir: string;
  const at = (...parts: string[]) => path.join(getWorkspaceDataDir(), ...parts);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-storage-care-'));
    process.env.FLUJO_DATA_DIR = dir;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    forgetCachedWorkspace(getCurrentWorkspace());
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function put(name: string, text: string | Buffer) {
    await fs.mkdir(path.dirname(at(name)), { recursive: true });
    await fs.writeFile(at(name), text);
  }

  async function result(conversationId: string, text: string, daysOld: number): Promise<string> {
    const { uri } = await writeRunResource({ conversationId, kind: 'text', data: { text }, producedBy: { source: 'tool-result' } }) as RunResourceEntry;
    const folder = at('db', 'run-resources', conversationId);
    const when = new Date(Date.now() - daysOld * DAY);
    for (const name of await fs.readdir(folder)) await fs.utimes(path.join(folder, name), when, when);
    return uri;
  }

  const disk = (free: number) => jest.spyOn(fs, 'statfs').mockResolvedValue({ bavail: free, bsize: 1, blocks: 1000 * GB } as never);

  it('removes only what a deleted chat left and nothing mentions, however old the rest is', async () => {
    const [kept, mentioned, packed, viaMentioned, fresh, gone] = Array.from({ length: 6 }, () => randomUUID());
    await put(`db/conversations/${kept}.json`, '{}');
    const ofChat = await result(kept, 'chat', 900);
    const ofMentioned = await result(mentioned, `see flujo://run/${viaMentioned}/x`, 900);
    const ofPacked = await result(packed, 'packed', 900);
    const ofViaMentioned = await result(viaMentioned, 'chain', 900);
    const ofFresh = await result(fresh, 'fresh', 0);
    const ofGone = await result(gone, `see itself flujo://run/${gone}/x`, 900);
    await put('db/persona-memories/note.json', JSON.stringify({ text: `line\n${mentioned}` }));
    await put('db/ultrateam/old.json.gz', gzipSync(JSON.stringify({ chat: packed })));
    await put('db/statistics/2020-01-01.jsonl', gone);

    expect(await tidyUp()).toEqual({ removed: 1, freedBytes: expect.any(Number) });
    expect(await readRunResource(ofGone)).toBeNull();
    for (const uri of [ofChat, ofMentioned, ofPacked, ofViaMentioned, ofFresh]) expect(await readRunResource(uri)).not.toBeNull();
    expect(await tidyUp()).toEqual({ removed: 0, freedBytes: 0 });
  });

  it.each(['backups/backup/archive.zip', 'db/search/chats.sqlite'])('does not treat a chat id inside %s as a live reference', async (name) => {
    const gone = randomUUID();
    const uri = await result(gone, 'from a deleted chat', 900);
    await put(name, `binary data that happens to name storage/conversations/${gone}.json`);

    expect((await tidyUp()).removed).toBe(1);
    expect(await readRunResource(uri)).toBeNull();
  });

  it.each(['browser-profile', 'recordings'])('does not open files below %s while finding unused chat data', async (folder) => {
    const gone = randomUUID();
    const uri = await result(gone, 'from a deleted chat', 900);
    await put(`${folder}/large.bin`, gone);
    const readdir = fs.readdir.bind(fs);
    jest.spyOn(fs, 'readdir').mockImplementation((async (directory, ...rest: []) => {
      if (String(directory).startsWith(at(folder))) throw new Error(`${folder} was opened`);
      return readdir(directory, ...rest);
    }) as typeof fs.readdir);

    expect((await tidyUp()).removed).toBe(1);
    expect(await readRunResource(uri)).toBeNull();
  });

  it('keeps what an archived request to an AI mentions, before and after the requests are packed', async () => {
    const [chat, mentioned] = [randomUUID(), randomUUID()];
    const uri = await result(mentioned, 'mentioned', 900);
    await put(`db/conversations/${chat}.json`, '{}');
    const text = `${'Some words before the link. '.repeat(400)}flujo://run/${mentioned}/x${' and some after it'.repeat(400)}`;
    await archiveModelDispatch({ conversationId: chat, nodeId: 'node', modelId: 'model', modelName: 'Model', adapter: 'openai', operation: 'create', attempt: 1,
      canonicalMessages: [], genericWire: [], sdkRequest: { messages: [{ role: 'user', content: text }] } });
    expect((await tidyUp()).removed).toBe(0);

    const yesterday = new Date(Date.now() - 2 * DAY);
    await fs.utimes(at('db', 'model-turns', chat, 'turns.log'), yesterday, yesterday);
    await packModelTurns();
    expect(await fs.readdir(at('db', 'model-turns', chat))).toEqual(['turns.pack']);
    expect((await tidyUp()).removed).toBe(0);
    expect(await readRunResource(uri)).not.toBeNull();
  });

  it('removes helper tasks of a deleted chat with it', async () => {
    const gone = randomUUID();
    const task = await createTask({ originConversationId: gone, flowId: 'flow', input: 'do it' } as never);
    await patchTask(task!.taskId, { status: 'completed' });
    const file = at('db', 'subflow-tasks', `${task!.taskId}.json`);
    const old = new Date(Date.now() - 30 * DAY);
    await fs.utimes(file, old, old);
    expect((await tidyUp()).removed).toBe(1);
    expect(await getTask(task!.taskId)).toBeNull();
  });

  it('is not misled by the saved lists, which name every chat with a workflow', async () => {
    const gone = randomUUID();
    const uri = await result(gone, 'from the workflow', 900);
    await saveWorkflowRun({ version: 1, runId: 'run', conversationId: gone, status: 'completed', finishedAt: 1 } as WorkflowRunRecord);
    const old = new Date(Date.now() - 30 * DAY);
    await fs.utimes(at('db', 'conversation-workflows', 'run.json'), old, old);
    await workflowRunIndex.checked();
    await saveIndexesNow();
    expect(await fs.readFile(at('db', 'indexes', 'conversation-workflows.json'), 'utf8')).toContain(gone);
    expect((await tidyUp()).removed).toBe(1);
    expect(await readRunResource(uri)).toBeNull();
  });

  it('does nothing by itself while the disk has room, and stops as soon as it has room again', async () => {
    const [older, newer] = [randomUUID(), randomUUID()];
    const ofNewer = await result(newer, 'newer', 400);
    const ofOlder = await result(older, 'older', 800);

    disk(6 * GB);
    expect(await tidyUpWhenDiskIsShort()).toEqual({ removed: 0, freedBytes: 0 });

    const nearly = { bavail: 5 * GB - 10, bsize: 1, blocks: 1000 * GB } as never;
    disk(6 * GB).mockResolvedValueOnce(nearly).mockResolvedValueOnce(nearly);
    expect((await tidyUpWhenDiskIsShort()).removed).toBe(1);
    expect(await readRunResource(ofOlder)).toBeNull();
    expect(await readRunResource(ofNewer)).not.toBeNull();
  });

  it.each(['readdir', 'stat', 'access'] as const)('waits out a machine that is busy for a moment, and removes nothing when %s keeps failing', async (call) => {
    const [chat, mentioned, gone] = [randomUUID(), randomUUID(), randomUUID()];
    await put(`db/conversations/${chat}.json`, '{}');
    await put('db/persona-memories/note.json', mentioned);
    const uris = [await result(chat, 'chat', 900), await result(mentioned, 'note', 900), await result(gone, 'gone', 900)];
    const real = (fs[call] as (...args: unknown[]) => Promise<unknown>).bind(fs);
    let failures = Infinity;
    jest.spyOn(fs, call).mockImplementation((async (...args: unknown[]) => {
      if (/persona-memories|db.conversations/.test(String(args[0])) && failures-- > 0) throw Object.assign(new Error('busy'), { code: 'EMFILE' });
      return real(...args);
    }) as never);
    await expect(tidyUp()).rejects.toThrow('busy');
    for (const uri of uris) expect(await readRunResource(uri)).not.toBeNull();

    failures = 1;
    expect((await tidyUp()).removed).toBe(1);
    expect(await Promise.all(uris.map(async (uri) => await readRunResource(uri) !== null))).toEqual([true, true, false]);
  });

  it('says that it did not work when nothing could be removed', async () => {
    const uri = await result(randomUUID(), 'gone', 900);
    const rm = jest.spyOn(fs, 'rm').mockRejectedValue(Object.assign(new Error('locked'), { code: 'EPERM' }));
    await expect(tidyUp()).rejects.toThrow();
    rm.mockRestore();
    expect(await readRunResource(uri)).not.toBeNull();
    expect((await tidyUp()).removed).toBe(1);
  });

  it('says how much each kind uses', async () => {
    await put(`db/conversations/${randomUUID()}.json`, 'x'.repeat(300));
    await put('db/statistics/2026-01-01.jsonl', 'x'.repeat(200));
    await put('db/planned-execution-runs/plan.json', 'x'.repeat(100));
    await put('db/persona-memories/agent/note.json', 'x'.repeat(50));
    await put('db/indexes/persona-memories/agent.records.json', 'x'.repeat(50));
    disk(2 * GB);
    const usage = await storageUsage();
    expect(usage.kinds).toEqual(expect.arrayContaining([
      { kind: 'chats', bytes: 300 }, { kind: 'statistics', bytes: 200 }, { kind: 'automations', bytes: 100 }, { kind: 'agentMemory', bytes: 100 },
    ]));
    expect(usage.disk).toEqual({ free: 2 * GB, total: 1000 * GB, short: true });
  });
});
