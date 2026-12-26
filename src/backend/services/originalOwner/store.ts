import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { withWorkspaceRuntimeLock, type PersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { runWithConcurrency } from '@/backend/services/mcp/utils/boundedConcurrency';
import { mayReadNativeHeldFileAgain, readNativeHeldFile } from '@/backend/execution/flow/handlers/nativeHeldFile';
import { closeSteps, isUncertain, startRun } from './record';
import { AccountBookSchema, OriginalOwnerError, ownerDigest, refuse, RunBookSchema, SingleBookSchema, TaskBookSchema,
  type OriginalOwnerBook, type OriginalOwnerRun, type OriginalOwnerTask } from './types';
import { grantsOthers } from '@/utils/privateFileMode';
import { realpath } from '@/utils/realpath';
import { createLogger } from '@/utils/logger';
import { isNotThere, REPLACE_FILE_RETRY_DELAYS_MS, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';

const log = createLogger('backend/services/originalOwner/store');
/** One small file per task and per run, so that saving an entry costs the same however much was done before. */
export const FILES_AT_ONCE = 16;
type HeldBook = { book: OriginalOwnerBook; saved: string[]; lock: PersonaRuntimeLock; filename: string; task: string | undefined; active: boolean };
const scopeRoot = globalThis as typeof globalThis & { __flujoOriginalOwnerBook?: AsyncLocalStorage<HeldBook> };
const held = scopeRoot.__flujoOriginalOwnerBook ??= new AsyncLocalStorage<HeldBook>();
// Already excluded from snapshots. This new namespace never opens old host/worker journals.
const directory = (...names: string[]) => path.join(getWorkspaceDbDir(), 'native-session-origins', 'owner-runtime-v1', ...names);
export const originalOwnerFilename = () => directory('book.json');
export const originalOwnerTaskFilename = (task: OriginalOwnerTask) => directory('tasks', `${ownerDigest([task.personaId, task.taskId])}.json`);
const runFilename = (run: Pick<OriginalOwnerRun, 'conversationId' | 'runId'>) => (
  directory('runs', `${ownerDigest([run.conversationId, run.runId])}.json`));

async function syncDirectory(name: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await fs.open(name, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
async function directories(create: boolean, last: string) {
  const database = path.resolve(getWorkspaceDbDir());
  for (const name of new Set([database, path.join(database, 'native-session-origins'), directory(), last])) {
    if (create) await fs.mkdir(name, { recursive: false, mode: 0o700 }).then(() => syncDirectory(path.dirname(name)), error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const stat = await fs.lstat(name);
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || path.relative(name, await realpath(name)) !== '') refuse('original_owner_path_changed');
    if (name !== database && process.platform !== 'win32'
      && (grantsOthers(stat) || stat.uid !== process.getuid?.())) refuse('original_owner_path_not_private');
  }
}
async function read<T>(filename: string, schema: z.ZodType<T>): Promise<T | undefined> {
  let bytes: Buffer;
  try {
    bytes = await retryTransientFileOperation(() => readNativeHeldFile(filename, { privateOwner: true }),
      { label: 'original-owner-book-read', delaysMs: REPLACE_FILE_RETRY_DELAYS_MS, jitterMs: 10, isTransient: mayReadNativeHeldFileAgain });
  } catch (error) {
    if (isNotThere(error)) return undefined;
    if ((await fs.stat(filename)).size === 0) refuse('original_owner_journal_invalid');
    throw error;
  }
  await directories(false, path.dirname(filename));
  let saved: { version?: unknown } | null;
  try { saved = JSON.parse(bytes.toString('utf8')); }
  catch { return refuse('original_owner_journal_invalid'); }
  const parsed = schema.safeParse(saved);
  if (parsed.success) return parsed.data;
  if (Number(saved?.version) > 2) refuse('original_owner_journal_newer', 'The owner accounts were saved by a newer FLUJO. Update FLUJO, then start this task again.');
  return refuse('original_owner_journal_invalid');
}
async function write<T>(lock: PersonaRuntimeLock, filename: string, schema: z.ZodType<T>, value: T): Promise<void> {
  schema.parse(value);
  await directories(true, path.dirname(filename));
  const temporary = directory(`.pending-${randomUUID()}`);
  let committed = false;
  const handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
    | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    await handle.writeFile(JSON.stringify(value)); await handle.sync(); await handle.close();
    await replaceFileWithRetry(temporary, filename, { label: 'original-owner-book-replace',
      beforeAttempt: async () => { await directories(false, path.dirname(filename)); await lock.assertOwned(); } });
    committed = true;
    await syncDirectory(path.dirname(filename));
  } finally {
    await handle.close().catch(() => {});
    if (!committed) await fs.unlink(temporary).catch(() => {});
  }
}

/** The single file stays the record until everything in it has its own file. After an end in between, the next start goes on with the runs that are missing. */
async function split(lock: PersonaRuntimeLock, single: z.infer<typeof SingleBookSchema>): Promise<void> {
  log.info(`Giving ${single.enrollments.length} task grants and ${single.runs?.length ?? 0} runs of the owner record files of their own. This happens once.`);
  const tasks = new Map(single.enrollments.map(({ personaId, taskId }) => [ownerDigest([personaId, taskId]), { personaId, taskId }]));
  await runWithConcurrency([...tasks.values()], FILES_AT_ONCE, async task => {
    const enrollments = single.enrollments.filter(item => item.personaId === task.personaId && item.taskId === task.taskId);
    const ids = new Set(enrollments.map(item => item.id));
    const book: OriginalOwnerBook = { accounts: [], enrollments, steps: single.steps.filter(step => ids.has(step.enrollmentId)) };
    for (const id of ids) {
      const last = single.runs?.filter(run => run.enrollmentId === id).sort((a, b) => a.createdAt - b.createdAt).at(-1);
      if (last) startRun(book, id, last.id);
    }
    closeSteps(book);
    await write(lock, originalOwnerTaskFilename(task), TaskBookSchema, taskBook(book));
  });
  const runs = new Map<string, OriginalOwnerRun[]>();
  for (const run of single.runs ?? []) runs.set(runFilename(run), [...runs.get(runFilename(run)) ?? [], run]);
  await runWithConcurrency([...runs], FILES_AT_ONCE, async ([filename, group]) => {
    const value = { version: 1 as const, runs: group }, saved = await read(filename, RunBookSchema).catch(() => undefined);
    if (JSON.stringify(saved) !== JSON.stringify(value)) await write(lock, filename, RunBookSchema, value);
  });
  await write(lock, originalOwnerFilename(), AccountBookSchema, { version: 2, accounts: single.accounts });
}
async function setAside(lock: PersonaRuntimeLock, filename: string): Promise<string> {
  const kept = directory(`unreadable-${Date.now()}-${path.basename(filename)}`);
  await replaceFileWithRetry(filename, kept, { label: 'original-owner-book-set-aside', beforeAttempt: () => lock.assertOwned() });
  return kept;
}
async function reportDamagedAccounts(file: string): Promise<void> {
  const { ticketService } = await import('@/backend/services/ticket');
  const filed = await ticketService.createTicket({
    title: 'Owner accounts could not be read',
    message: 'The file with the owner accounts was damaged. FLUJO moved it aside and goes on. Tasks that work with an owner account stop until you set it up again: '
      + `connect its AI model again, then give the task its permission again. The damaged file is kept here: ${file}`,
    labels: ['owner-accounts'],
    source: 'host',
  }, { kind: 'owner-accounts-damaged', file });
  if (!filed.success) throw new Error(filed.error);
}
async function readAccounts(lock?: PersonaRuntimeLock): Promise<OriginalOwnerBook['accounts']> {
  const saved = await read(originalOwnerFilename(), AccountBookSchema.or(SingleBookSchema)).catch(async error => {
    if (!(error instanceof OriginalOwnerError) || error.code !== 'original_owner_journal_invalid') throw error;
    if (!lock) return { version: 2 as const, accounts: await mutateOriginalOwnerBook(null, async book => book.accounts) };
    const kept = await setAside(lock, originalOwnerFilename());
    log.error('The file with the owner accounts was damaged and is set aside.', { kept });
    await reportDamagedAccounts(kept).catch(failed => log.warn('No ticket says that the owner accounts were damaged.', failed));
    return undefined;
  });
  if (saved?.version !== 1) return saved?.accounts ?? [];
  if (!lock) return mutateOriginalOwnerBook(null, async book => book.accounts);
  await split(lock, saved);
  return saved.accounts;
}
const taskBook = ({ enrollments, steps, closed }: OriginalOwnerBook) => ({ version: 1 as const, enrollments, steps, closed });
const files = (book: OriginalOwnerBook) => [JSON.stringify(book.accounts), JSON.stringify(taskBook(book))];
export async function readTask(filename: string | undefined): Promise<Omit<OriginalOwnerBook, 'accounts'>> {
  const saved = filename && await read(filename, TaskBookSchema);
  return saved ? { enrollments: saved.enrollments, steps: saved.steps, closed: saved.closed } : { enrollments: [], steps: [] };
}

/** What this task may use. The accounts are looked at only because an earlier FLUJO kept both in one file, and they hold up no task. */
export async function readOriginalOwnerEnrollments(task: OriginalOwnerTask): Promise<OriginalOwnerBook['enrollments']> {
  await readable(originalOwnerFilename(), () => readOriginalOwnerBook(null));
  return (await readTask(originalOwnerTaskFilename(task))).enrollments;
}
/** Accounts, and the records of this one task. */
export async function readOriginalOwnerBook(task: OriginalOwnerTask | null): Promise<OriginalOwnerBook> {
  const current = held.getStore(), filename = task ? originalOwnerTaskFilename(task) : undefined;
  if (current?.active && current.filename === originalOwnerFilename() && (!filename || current.task === filename)) return current.book;
  const accounts = await readAccounts();
  return { accounts, ...await readTask(filename) };
}
const unreadable = new Set<string>();
/** Undefined for a file nobody can read: damaged, written by a newer FLUJO, or no longer private. It holds up nothing but itself. */
export async function readable<T>(filename: string, load: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await load();
    unreadable.delete(filename);
    return value;
  } catch (error) {
    if (!unreadable.has(filename)) log.warn(`Could not read the owner record ${filename}:`, error);
    unreadable.add(filename);
    return undefined;
  }
}
/** Every task that can be read, for the owner's overview. */
export async function readOriginalOwnerBooks(): Promise<OriginalOwnerBook[]> {
  const accounts = await readAccounts();
  const names = await fs.readdir(directory('tasks')).catch(error => { if (isNotThere(error)) return []; throw error; });
  const books: OriginalOwnerBook[] = [];
  await runWithConcurrency(names, FILES_AT_ONCE, async name => {
    const filename = directory('tasks', name), task = await readable(filename, () => readTask(filename));
    if (task) books.push({ accounts, ...task });
  });
  return books;
}
/** A person decided: the uncertain steps stay counted as used, and the task may run again. A record nobody can read is kept under another name. */
export async function releaseInterruptedTask(task: OriginalOwnerTask): Promise<void> {
  const filename = originalOwnerTaskFilename(task);
  await withWorkspaceRuntimeLock('original-owner', async lock => {
    const saved = await readable(filename, () => readTask(filename));
    if (!saved) {
      await setAside(lock, filename);
      return;
    }
    const book: OriginalOwnerBook = { accounts: [], ...saved };
    closeSteps(book, isUncertain);
    await write(lock, filename, TaskBookSchema, taskBook(book));
  });
}
/** A single cross-process writer covers account revocation, step CAS and budget reservations. */
export async function mutateOriginalOwnerBook<T>(task: OriginalOwnerTask | null, change: (book: OriginalOwnerBook) => Promise<T>): Promise<T> {
  const current = held.getStore(), filename = task ? originalOwnerTaskFilename(task) : undefined;
  if (current?.active && current.filename === originalOwnerFilename()) {
    if (filename && current.task !== filename) refuse('original_owner_writer_required');
    await current.lock.assertOwned();
    return change(current.book);
  }
  return withWorkspaceRuntimeLock('original-owner', async lock => {
    const book: OriginalOwnerBook = { accounts: await readAccounts(lock), ...await readTask(filename) };
    const operation: HeldBook = { book, saved: files(book), lock, filename: originalOwnerFilename(), task: filename, active: true };
    try {
      return await held.run(operation, async () => {
        const result = await change(book);
        await flushOriginalOwnerBook();
        return result;
      });
    } finally { operation.active = false; }
  });
}
function writer(): HeldBook {
  const current = held.getStore();
  if (!current?.active || current.filename !== originalOwnerFilename()) refuse('original_owner_writer_required');
  return current;
}
/** Explicit durability barrier, including nested Parent commits, BEFORE an effect. */
export async function flushOriginalOwnerBook(): Promise<void> {
  const current = writer();
  closeSteps(current.book);
  const [accounts, task] = files(current.book);
  if (accounts !== current.saved[0]) {
    await write(current.lock, current.filename, AccountBookSchema, { version: 2, accounts: current.book.accounts });
    current.saved[0] = accounts;
  }
  if (task !== current.saved[1]) {
    if (!current.task) refuse('original_owner_writer_required');
    await write(current.lock, current.task, TaskBookSchema, taskBook(current.book));
    current.saved[1] = task;
  }
}
/** Which owner a conversation's run belongs to. It goes with the conversation. */
export async function readOriginalOwnerRuns(run: Pick<OriginalOwnerRun, 'conversationId' | 'runId'>): Promise<OriginalOwnerRun[]> {
  await readOriginalOwnerBook(null);
  return (await read(runFilename(run), RunBookSchema))?.runs ?? [];
}
export async function addOriginalOwnerRun(run: OriginalOwnerRun): Promise<void> {
  await write(writer().lock, runFilename(run), RunBookSchema, { version: 1, runs: [...await readOriginalOwnerRuns(run), run] });
}
export interface OwnerRunFile { filename: string; conversationId: string }
/** The files that say which chat an owner account worked in. One nobody can read is left out and stays. */
export async function ownerRunFiles(): Promise<OwnerRunFile[]> {
  const names = await fs.readdir(directory('runs')).catch(error => { if (isNotThere(error)) return []; throw error; });
  const found: OwnerRunFile[] = [];
  await runWithConcurrency(names, FILES_AT_ONCE, async name => {
    const filename = directory('runs', name), book = await readable(filename, () => read(filename, RunBookSchema));
    if (book?.runs[0]) found.push({ filename, conversationId: book.runs[0].conversationId });
  });
  return found;
}
