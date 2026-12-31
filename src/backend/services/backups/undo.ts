import { promises as fs } from 'node:fs';
import path from 'node:path';
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import pick from 'lodash/pick';
import pickBy from 'lodash/pickBy';
import { listConversationIds, loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { conversationsSetAside, putConversationBack } from '@/backend/execution/flow/conversationTrash';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import { isNotThere } from '@/utils/transientFileRetry';
import { chatIdsIn } from './leftToRestore';
import { openBackup, readJson } from './openBackup';
import { STORAGE_KEYS } from './layout';
import { RECORDS } from './records';

/**
 * What a restore changes is kept as it was until nobody can take it back any more. A chat waits in the trash, the rest
 * in the folder of the restore:
 *   before.json   what was here besides chats, and which chats
 *   touched.json  what the restore changed, how that was before, and how it and what was added looked right afterwards
 */
type Records = Record<string, Record<string, unknown>>;
interface Before { records: Records; chats: string[] }
interface Touched { before: Records; after: Records; chats: { changed: string[]; added: string[] } }

const filesIn = (folder: string) => ({
  before: path.join(folder, 'before.json'), touched: path.join(folder, 'touched.json'),
});

async function readKept<T>(file: string): Promise<T | undefined> {
  const text = await fs.readFile(file, 'utf8').catch(error => { if (isNotThere(error)) return undefined; throw error; });
  return text === undefined ? undefined : JSON.parse(text) as T;
}

/** Written whole or not at all, so what is there can be relied on after an interruption. */
async function keep(file: string, value: unknown): Promise<void> {
  await fs.writeFile(`${file}.part`, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(`${file}.part`, file);
}

interface Restore {
  folder: string;
  input: ZipInput;
  selections: readonly string[];
  /** The id a chat gets that comes back beside the one that is here. */
  newId: (chatId: string) => string;
  /** The time the chats that made room have in the trash. */
  asideAt: number;
  signal?: AbortSignal;
}

/** The way it looks once it was kept, so that the two can be compared. */
const readAsKept = async (selection: string) => JSON.parse(JSON.stringify(await RECORDS[selection].read())) as Record<string, unknown>;
const recordsNow = async (selections: readonly string[]): Promise<Records> => Object.fromEntries(
  await Promise.all(selections.filter(selection => selection in RECORDS).map(async selection => [selection, await readAsKept(selection)] as const)),
);
const chatsIn = async ({ input, selections }: Restore) => selections.includes('chatHistory') ? chatIdsIn((await openBackup(input)).members.keys()) : [];

/** Keeps what is here now, once, before the first thing comes back. */
export async function keepBefore(restore: Restore): Promise<void> {
  const files = filesIn(restore.folder);
  if (await readKept(files.before)) return;
  await keep(files.before, { records: await recordsNow(restore.selections), chats: await listConversationIds() } satisfies Before);
}

/** The names of everything in the backup besides chats. */
async function namesIn({ input, selections }: Restore): Promise<Map<string, Set<string>>> {
  const { members } = await openBackup(input);
  return new Map(await Promise.all(selections.filter(selection => selection in RECORDS).map(async selection => {
    const names = await Promise.all(STORAGE_KEYS[selection].map(async key => {
      const member = members.get(`storage/${key}.json`);
      return member ? RECORDS[selection].inBackup(await readJson(input, member).catch(() => undefined), key) : [];
    }));
    return [selection, new Set(names.flat())] as const;
  })));
}

/** Notes what the restore changed. Answers whether there is anything to take back. */
export async function noteTouched(restore: Restore): Promise<boolean> {
  const files = filesIn(restore.folder);
  const before = await readKept<Before>(files.before);
  if (!before) return false;
  const [now, names, archived, chatsNow] = await Promise.all([recordsNow(restore.selections), namesIn(restore), chatsIn(restore), listConversationIds()]);
  const wasHere = new Set(before.chats);
  const isHere = new Set(chatsNow);
  const isAdded = (selection: string, name: string, record: unknown) =>
    !(name in before.records[selection])
    && (RECORDS[selection].namesOf?.(name, record) ?? [name]).some(one => names.get(selection)?.has(one));
  const isChanged = (selection: string, name: string) => name in before.records[selection] && !isEqual(before.records[selection][name], now[selection][name]);
  const after = mapValues(now, (records, selection) => pickBy(records, (record, name) => isAdded(selection, name, record) || isChanged(selection, name)));
  const touched: Touched = {
    before: mapValues(before.records, (records, selection) => pickBy(records, (_record, name) => name in after[selection])),
    after,
    chats: {
      changed: await conversationsSetAside(restore.asideAt),
      added: archived.flatMap(id => [id, restore.newId(id)]).filter(id => isHere.has(id) && !wasHere.has(id)),
    },
  };
  await keep(files.touched, touched);
  return [...Object.values(after).map(Object.keys), ...Object.values(touched.chats)].some(({ length }) => length > 0);
}

/**
 * Puts what a restore changed back as it was, and what it added into the trash. What somebody changed or went on with
 * since stays as it is. Answers how much of it there is.
 */
export async function undoRestore({ folder, selections, since, asideAt, signal }: Pick<Restore, 'folder' | 'selections' | 'asideAt' | 'signal'> & { since: number }): Promise<number> {
  const files = filesIn(folder);
  const touched = await readKept<Touched>(files.touched);
  if (!touched) return 0;
  let kept = 0;
  const stays = new Set<string>();
  for (const id of [...touched.chats.changed, ...touched.chats.added]) {
    const chat = await loadConversationFileMetadata<{ updatedAt?: number }>(id);
    const isGoneOnWith = (chat?.updatedAt ?? 0) > since;
    if (isGoneOnWith) kept += 1;
    if (!chat || isGoneOnWith) stays.add(id);
  }
  await deleteConversations(touched.chats.added.filter(id => !stays.has(id)), 'never', 'only-these');
  for (const id of touched.chats.changed) {
    signal?.throwIfAborted();
    if (!stays.has(id)) await putConversationBack(id, asideAt);
  }
  for (const selection of selections.filter(one => one in RECORDS).toReversed()) {
    signal?.throwIfAborted();
    const kind = RECORDS[selection];
    const now = await readAsKept(selection);
    const [before, after] = await Promise.all([touched.before, touched.after].map(async ({ [selection]: records = {} }) => await kind.asNow?.(records, since) ?? records));
    const isLike = (then: Record<string, unknown>, name: string) => name in then && (kind.isSame ?? isEqual)(now[name], then[name]);
    const back: string[] = [];
    for (const name of Object.keys(after)) {
      if (!(name in now) || isLike(before, name)) continue;
      if (isLike(after, name)) back.push(name);
      else kept += 1;
    }
    await kind.put(pick(before, back));
    for (const name of back) if (!(name in before)) await kind.remove(name);
  }
  return kept;
}

export async function forgetBefore(folder: string): Promise<void> {
  await Promise.all(Object.values(filesIn(folder)).map(file => fs.rm(file, { force: true })));
}
