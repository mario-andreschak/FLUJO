import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ticketService } from '@/backend/services/ticket';
import { ensureWorkspaceDirs } from '@/utils/workspace';
import { interruptedTasks, isTaskInterrupted } from '@/backend/services/originalOwner/interrupted';
import { liveSteps, startRun, usedBudget, wasAdmitted, wasSpent } from '@/backend/services/originalOwner/record';
import { deleteChatRecords, deleteOwnerRunsWithoutChat } from '@/backend/services/storageCare/chatRecords';
import { addOriginalOwnerRun, flushOriginalOwnerBook, mutateOriginalOwnerBook, originalOwnerFilename, originalOwnerTaskFilename, ownerRunFiles, readOriginalOwnerBook,
  readOriginalOwnerBooks, readOriginalOwnerEnrollments, readOriginalOwnerRuns, releaseInterruptedTask } from '@/backend/services/originalOwner/store';
import { ownerDigest, type OriginalOwnerAccount, type OriginalOwnerEnrollment, type OriginalOwnerRun,
  type OriginalOwnerStep } from '@/backend/services/originalOwner/types';

const task = { personaId: 'persona', taskId: 'task' }, other = { personaId: 'persona', taskId: 'other' };
const approval = { ownerId: 'owner', credentialId: 'administrator', policyRevision: ownerDigest('policy') };
const account: OriginalOwnerAccount = { id: 'account', ownerId: 'owner', modelId: 'model', kind: 'openai', modelDigest: ownerDigest('model'),
  credential: 'encrypted:fixture', routingHeaders: {}, state: 'active', approval, createdAt: 1, updatedAt: 1 };
const enrollment = (id: string, owner = task): OriginalOwnerEnrollment => ({ id, ...owner, workspace: 'default', ownerId: 'owner',
  accountId: 'account', modelId: 'model', workerAuthorizationDigest: ownerDigest('worker'), approval, allowedTools: [], commands: [],
  budget: { maxModelSteps: null, maxOutputTokens: null }, state: 'active', createdAt: 1, updatedAt: 1 });
const step = (id: string, detail: Partial<OriginalOwnerStep> = {}): OriginalOwnerStep => ({ id, enrollmentId: 'enrollment', accountId: 'account',
  kind: 'model', originalRunId: 'run', leaseId: 'lease', modelDigest: ownerDigest('model'), state: 'completed', usage: null,
  createdAt: 1, updatedAt: 1, ...detail });
const run = (id: string, createdAt: number, enrollmentId = 'enrollment'): OriginalOwnerRun => ({ id, enrollmentId, ...task, ownerId: 'owner',
  workspace: 'default', activityId: 'activity', dispatchId: `dispatch-${id}`, revisionId: 'revision', conversationId: `conversation-${id}`,
  runId: `run-${id}`, modelId: 'model', modelDigest: ownerDigest('model'), flowId: 'flow', planDigest: ownerDigest('plan'), createdAt });

let directory: string;
const previous = process.env.FLUJO_DATA_DIR;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-original-owner-record-'));
  process.env.FLUJO_DATA_DIR = directory;
  await ensureWorkspaceDirs();
  liveSteps.clear();
});
afterEach(async () => {
  if (previous === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previous;
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
async function enroll(owner = task, id = 'enrollment') {
  await mutateOriginalOwnerBook(owner, async book => { book.accounts = [account]; book.enrollments.push(enrollment(id, owner)); startRun(book, id, 'run'); });
}
const size = async (owner = task) => (await fs.stat(originalOwnerTaskFilename(owner))).size;

it('stays the same size after 200,000 steps, still counts the budget and still refuses every spent call-site', async () => {
  await enroll();
  const work = (first: number, count: number) => mutateOriginalOwnerBook(task, async book => {
    for (let ordinal = first; ordinal < first + count; ordinal++) {
      book.steps.push(step(`model-${ordinal}`, { nodeId: 'process', ordinal, senderId: 'sender', maxOutputTokens: 40, usage: { inputTokens: 5, outputTokens: 2 } }),
        step(`tool-${ordinal}`, { kind: 'tool', nativeRunId: 'native' }));
    }
  });
  await work(0, 1_000);
  const small = await size();
  for (let first = 1_000; first < 100_000; first += 9_000) await work(first, 9_000);
  expect(await size()).toBeLessThan(small + 32);
  const book = await readOriginalOwnerBook(task);
  expect(book.steps).toEqual([]);
  expect(usedBudget(book, 'enrollment')).toEqual({ modelSteps: 100_000, outputTokens: 200_000 });
  expect(wasSpent(book, 'enrollment', 'run', 'process', 0)).toBe(true);
  expect(wasSpent(book, 'enrollment', 'run', 'process', 99_999)).toBe(true);
  expect(wasSpent(book, 'enrollment', 'run', 'process', 100_000)).toBe(false);
}, 60_000);

it('keeps a call-site that was never sent free when a later one is already spent', async () => {
  await enroll();
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('two', { nodeId: 'process', ordinal: 2 }), step('zero', { nodeId: 'process', ordinal: 0 })); });
  const book = await readOriginalOwnerBook(task);
  expect([0, 1, 2, 3].map(ordinal => wasSpent(book, 'enrollment', 'run', 'process', ordinal))).toEqual([true, false, true, false]);
  await mutateOriginalOwnerBook(task, async open => { open.steps.push(step('one', { nodeId: 'process', ordinal: 1 })); });
  expect((await readOriginalOwnerBook(task)).closed?.enrollment.run?.spent).toEqual([['process', 0, 2]]);
});

it('writes nothing of another task, however many tasks there are', async () => {
  await enroll(); await enroll(other, 'second');
  const before = await fs.stat(originalOwnerTaskFilename(other));
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('open', { state: 'unknown' })); });
  expect((await fs.stat(originalOwnerTaskFilename(other))).mtimeMs).toBe(before.mtimeMs);
  expect((await readOriginalOwnerBook(other)).steps).toEqual([]);
  expect((await readOriginalOwnerBooks()).flatMap(book => book.enrollments.map(item => item.id)).sort()).toEqual(['enrollment', 'second']);
});

it('counts a send without a reported or allowed output as an unknown output', async () => {
  await enroll();
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('open-ended', { senderId: 'sender', maxOutputTokens: null })); });
  expect(usedBudget(await readOriginalOwnerBook(task), 'enrollment')).toEqual({ modelSteps: 1, outputTokens: null });
});

it('holds a task after FLUJO was killed in the middle of a run, until a person decides', async () => {
  await enroll(); await enroll(other, 'second');
  liveSteps.add('native');
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('native', { kind: 'native', state: 'sending' })); await flushOriginalOwnerBook(); });
  expect(await isTaskInterrupted('persona', 'task')).toBe(false);

  liveSteps.clear();
  expect([...await interruptedTasks('persona', ['task', 'other', 'never-enrolled'])]).toEqual(['task']);
  await releaseInterruptedTask(task);
  expect(await isTaskInterrupted('persona', 'task')).toBe(false);
  const book = await readOriginalOwnerBook(task);
  expect(book.accounts).toEqual([account]);
  expect(book.steps).toEqual([]);
  expect(wasAdmitted(book, 'enrollment', 'run')).toBe(true);
});

it('counts all output an uncertain send was allowed, also after a person let the task go on', async () => {
  await enroll();
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('lost', { nodeId: 'process', ordinal: 0, state: 'unknown',
    senderId: 'sender', maxOutputTokens: 40, usage: { inputTokens: 1, outputTokens: 3 } })); });
  await releaseInterruptedTask(task);
  const book = await readOriginalOwnerBook(task);
  expect(usedBudget(book, 'enrollment')).toEqual({ modelSteps: 1, outputTokens: 40 });
  expect(wasSpent(book, 'enrollment', 'run', 'process', 0)).toBe(true);
});

it('holds a task whose record cannot be read, leaves every other one alone, and keeps the damaged file when a person decides', async () => {
  await enroll(); await enroll(other, 'second');
  await fs.writeFile(originalOwnerTaskFilename(task), '{ damaged');
  expect([...await interruptedTasks('persona', ['task', 'other', 'never-enrolled'])]).toEqual(['task']);
  expect((await readOriginalOwnerBooks()).flatMap(book => book.enrollments.map(item => item.id))).toEqual(['second']);

  await releaseInterruptedTask(task);
  expect([...await interruptedTasks('persona', ['task', 'other'])]).toEqual([]);
  expect((await readOriginalOwnerBook(task)).enrollments).toEqual([]);
  const folder = path.dirname(originalOwnerFilename()), aside = (await fs.readdir(folder)).filter(name => name.startsWith('unreadable-'));
  expect(aside).toHaveLength(1);
  expect(await fs.readFile(path.join(folder, aside[0]), 'utf8')).toBe('{ damaged');
});

it('still knows which tasks were interrupted when the accounts cannot be read', async () => {
  await enroll(); await enroll(other, 'second');
  await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('lost', { state: 'unknown' })); });
  await fs.writeFile(originalOwnerFilename(), '{ damaged');
  expect([...await interruptedTasks('persona', ['task', 'other'])]).toEqual(['task']);
});

describe('a file with the owner accounts that cannot be read', () => {
  const kept = async () => (await fs.readdir(path.dirname(originalOwnerFilename()))).filter(name => name.startsWith('unreadable-'));

  it.each(['{ damaged', ''])('holds up no task, stays under another name and is told once (%j)', async content => {
    await enroll();
    await mutateOriginalOwnerBook(task, async book => { book.steps.push(step('lost', { state: 'unknown' })); });
    await fs.writeFile(originalOwnerFilename(), content);
    expect(await readOriginalOwnerEnrollments(other)).toEqual([]);
    expect((await readOriginalOwnerEnrollments(task)).map(item => item.id)).toEqual(['enrollment']);
    expect(await readOriginalOwnerBook(task)).toMatchObject({ accounts: [], enrollments: [{ id: 'enrollment' }] });
    expect(await isTaskInterrupted('persona', 'task')).toBe(true);

    const [name, ...more] = await kept();
    expect(more).toEqual([]);
    const file = path.join(path.dirname(originalOwnerFilename()), name);
    expect(await fs.readFile(file, 'utf8')).toBe(content);
    expect((await ticketService.listTickets()).items.map(ticket => ticket.event)).toEqual([{ kind: 'owner-accounts-damaged', file }]);

    await mutateOriginalOwnerBook(null, async book => { book.accounts.push(account); });
    expect((await readOriginalOwnerBook(task)).accounts).toEqual([account]);
  });

  it('is read again when it is only busy for a moment', async () => {
    await enroll();
    const open = fs.open.bind(fs);
    let busy = 2;
    const opening = jest.spyOn(fs, 'open').mockImplementation(async (file, ...rest) => {
      if (String(file) === originalOwnerFilename() && busy-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return open(file, ...rest);
    });
    try {
      expect((await readOriginalOwnerBook(task)).accounts).toEqual([account]);
      expect(busy).toBeLessThan(0);
      expect(await kept()).toEqual([]);
    } finally { opening.mockRestore(); }
  });

  it('is left alone when a newer FLUJO saved it, and only the tasks that need it stop', async () => {
    await enroll();
    const newer = JSON.stringify({ version: 3, accounts: [] });
    await fs.writeFile(originalOwnerFilename(), newer);
    expect(await readOriginalOwnerEnrollments(other)).toEqual([]);
    await expect(readOriginalOwnerBook(task)).rejects.toThrow('Update FLUJO, then start this task again.');
    expect(await fs.readFile(originalOwnerFilename(), 'utf8')).toBe(newer);
    expect(await kept()).toEqual([]);
  });
});

describe('which chat a run belongs to', () => {
  const conversations = async () => (await ownerRunFiles()).map(({ conversationId }) => conversationId).sort();
  const long = Date.now() + 2 * 24 * 60 * 60 * 1_000;
  beforeEach(async () => {
    await mutateOriginalOwnerBook(null, async () => {
      for (const id of ['kept', 'gone', 'trash']) await addOriginalOwnerRun(run(id, 1));
    });
  });

  it('goes with the chat', async () => {
    expect(await deleteChatRecords(new Set(['conversation-gone']))).toEqual(new Set());
    expect(await conversations()).toEqual(['conversation-kept', 'conversation-trash']);
    expect(await readOriginalOwnerRuns(run('kept', 1))).toEqual([run('kept', 1)]);
  });

  it('goes after a start when an earlier FLUJO left it, but not of a chat that is there, in the trash or only just begun', async () => {
    const folder = path.join(path.dirname(path.dirname(path.dirname(originalOwnerFilename()))), 'conversations');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'conversation-kept.json'), '{}');
    const inTrash = (id: string) => id === 'conversation-trash';
    await deleteOwnerRunsWithoutChat(inTrash);
    expect(await conversations()).toEqual(['conversation-gone', 'conversation-kept', 'conversation-trash']);
    await deleteOwnerRunsWithoutChat(inTrash, long);
    expect(await conversations()).toEqual(['conversation-kept', 'conversation-trash']);
  });

  it('stays when nobody can read it', async () => {
    const [{ filename }] = await ownerRunFiles();
    await fs.writeFile(filename, 'damaged');
    await deleteOwnerRunsWithoutChat(() => false, long);
    expect(await fs.readFile(filename, 'utf8')).toBe('damaged');
    expect(await conversations()).toEqual([]);
  });
});

it('creates no files for somebody who never enrolled a task', async () => {
  expect(await isTaskInterrupted('persona', 'task')).toBe(false);
  await expect(fs.stat(path.dirname(originalOwnerFilename()))).rejects.toMatchObject({ code: 'ENOENT' });
});

describe('the single file of an earlier FLUJO', () => {
  const single = { version: 1, accounts: [account], enrollments: [enrollment('enrollment'), enrollment('second', other)],
    steps: [step('old', { originalRunId: 'first', nodeId: 'process', ordinal: 0, senderId: 'sender', maxOutputTokens: 9 }),
      step('new', { originalRunId: 'last', nodeId: 'process', ordinal: 0, senderId: 'sender', maxOutputTokens: 9, usage: { inputTokens: 1, outputTokens: 4 } }),
      step('native', { originalRunId: 'last', kind: 'native' }), step('lost', { enrollmentId: 'second', kind: 'tool', state: 'unknown' })],
    runs: [run('last', 2), run('first', 1)] };
  async function install() {
    let folder = path.join(path.dirname(path.dirname(path.dirname(originalOwnerFilename()))));
    for (const name of ['native-session-origins', 'owner-runtime-v1']) await fs.mkdir(folder = path.join(folder, name), { mode: 0o700 });
    await fs.writeFile(originalOwnerFilename(), JSON.stringify(single), { mode: 0o600 });
  }
  async function expectEverythingKept() {
    const book = await readOriginalOwnerBook(task);
    expect(book.accounts).toEqual([account]);
    expect(book.steps).toEqual([]);
    expect(usedBudget(book, 'enrollment')).toEqual({ modelSteps: 2, outputTokens: 13 });
    expect(wasSpent(book, 'enrollment', 'last', 'process', 0)).toBe(true);
    expect(wasAdmitted(book, 'enrollment', 'last')).toBe(true);
    expect(await isTaskInterrupted('persona', 'other')).toBe(true);
    expect(await readOriginalOwnerRuns(run('first', 1))).toEqual([run('first', 1)]);
    expect(JSON.parse(await fs.readFile(originalOwnerFilename(), 'utf8'))).toEqual({ version: 2, accounts: [account] });
  }
  it('is taken over completely by the first read', async () => {
    await install();
    await expectEverythingKept();
  });
  it('is taken over completely when FLUJO ended in the middle of it, without writing the runs again', async () => {
    await install();
    const rename = fs.rename.bind(fs);
    const written: string[] = [];
    const ending = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      written.push(path.basename(path.dirname(String(to))));
      if (String(to) === originalOwnerFilename()) throw new Error('the process ended here');
      return rename(from, to);
    });
    await expect(readOriginalOwnerBook(task)).rejects.toThrow('the process ended here');
    expect(written.filter(folder => folder === 'runs')).toHaveLength(2);
    ending.mockImplementation(async (from, to) => { written.push(path.basename(path.dirname(String(to)))); return rename(from, to); });
    await expectEverythingKept();
    expect(written.filter(folder => folder === 'runs')).toHaveLength(2);
    ending.mockRestore();
  });
});
