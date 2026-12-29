import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { computerSignInHolder } from '@/backend/services/accounts/access';
import { currentAccountPrincipal, currentAutomationStarter } from '@/backend/services/accounts/context';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { hasNoChatHere, type ChatMarks } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { fileErrorCode, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { firstVersionOf, openConversationIndex, touchConversationsInIndex } from './conversationIndex';
import { isRunOfAutomation } from './summarizeConversation';

const log = createLogger('backend/execution/flow/conversationMarks');

/** `own`: with several people, that this one takes part in the chat. */
type Marks = Record<string, { pinned?: true; archivedAt?: number; seenAt?: number; own?: true }>;

/** What one person set for the chats. `since`: what finished before the marks began counts as seen. */
export interface PersonMarks {
  person: string;
  since: number;
  oldPinsTaken?: true;
  /** The line on the start page about the chats of other apps was used or closed. */
  otherChatsLine?: 'gone';
  marks: Marks;
}

const host = globalThis as typeof globalThis & { __flujoConversationMarks?: Map<string, PersonMarks> };
const known = host.__flujoConversationMarks ??= new Map();

const marksDir = () => path.join(getWorkspaceDataDir(), 'db', 'conversation-marks');
const fileOf = (person: string) => path.join(marksDir(), `${crypto.createHash('sha256').update(person).digest('hex')}.json`);
const BEFORE_SIGN_IN = 'workspace-owner';
/** Whose marks these are, where people sign in. */
export const signedInPerson = ({ person }: PersonMarks): string | undefined => person === BEFORE_SIGN_IN ? undefined : person;
/** What comes in the very moment in which the marks begin is new. */
const justBefore = () => Date.now() - 1;
const currentPerson = () => currentAccountPrincipal()?.userId ?? BEFORE_SIGN_IN;

function readable(value: unknown, person: string): value is PersonMarks {
  const file = value as Partial<PersonMarks> | null;
  return file?.person === person && Number.isFinite(file.since) && Boolean(file.marks) && typeof file.marks === 'object';
}

async function readFileOf(person: string): Promise<PersonMarks | undefined> {
  const file = fileOf(person);
  let text: string;
  try {
    text = await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'chat-marks-read' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const stored = JSON.parse(text) as unknown;
    if (readable(stored, person)) return stored;
  } catch { /* set aside below */ }
  log.warn('The marks of the chats are damaged. They are set aside and start again.');
  await fs.rename(file, `${file}.corrupted.${Date.now()}.bak`);
  return undefined;
}

/** Everything from before people signed in was done by the one who turned the sign-in on: their first marks are those. */
async function firstMarksOf(person: string): Promise<PersonMarks> {
  const { accounts } = await loadAccountsState();
  const earlier = person !== BEFORE_SIGN_IN && accounts && computerSignInHolder(accounts)?.id === person
    ? await readFileOf(BEFORE_SIGN_IN) : undefined;
  return { since: justBefore(), marks: {}, ...earlier, person };
}

/** Runs in the queue of this person's marks, so that a change never starts from an older copy. */
async function ownMarks(person: string): Promise<PersonMarks> {
  const key = fileOf(person);
  const have = known.get(key);
  if (have) return have;
  const stored = await readFileOf(person);
  const marks = stored ?? await firstMarksOf(person);
  if (!stored) await writeFileAtomic(fileOf(person), JSON.stringify(marks));
  known.set(key, marks);
  return marks;
}

/** Marks that cannot be read right now never keep the list from showing. */
export async function loadConversationMarks(): Promise<PersonMarks> {
  const person = currentPerson();
  try {
    return known.get(fileOf(person)) ?? await runInWriteChain(fileOf(person), () => ownMarks(person));
  } catch (error) {
    log.warn('The marks of the chats cannot be read right now; the list is shown without them.', error);
    return { person, since: justBefore(), marks: {} };
  }
}

/** The newest marks, for a row that has to fit to the version read in the same moment. */
export function newestMarks(loaded: PersonMarks): PersonMarks {
  return known.get(fileOf(loaded.person)) ?? loaded;
}

export const markOf = ({ marks }: PersonMarks, id: string): Marks[string] | undefined => marks[firstVersionOf(id)];

async function change(person: string, edit: (marks: PersonMarks) => PersonMarks): Promise<void> {
  await runInWriteChain(fileOf(person), async () => {
    const next = edit(await ownMarks(person));
    await writeFileAtomic(fileOf(person), JSON.stringify(next));
    known.set(fileOf(person), next);
  });
}

function patch(marks: Marks, id: string, wanted: ChatMarks): void {
  const mark = { ...marks[id] };
  if (wanted.pinned) mark.pinned = true;
  else if (wanted.pinned !== undefined) delete mark.pinned;
  if (wanted.archivedAt === null) delete mark.archivedAt;
  else if (wanted.archivedAt !== undefined) mark.archivedAt = wanted.archivedAt;
  if (wanted.seenAt !== undefined) mark.seenAt = wanted.seenAt === null ? 0 : Math.max(mark.seenAt ?? 0, wanted.seenAt);
  if (Object.keys(mark).length) marks[id] = mark;
  else delete marks[id];
}

export function isChatMarks(value: unknown): value is ChatMarks {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, item]) => item === null
    ? ['pinned', 'archivedAt', 'seenAt'].includes(key)
    : key === 'pinned' ? typeof item === 'boolean'
      : ['archivedAt', 'seenAt'].includes(key) && typeof item === 'number' && Number.isFinite(item) && item >= 0);
}

/** An automation stays pinned from run to run, so its pin is not on one chat. */
export const markOfAutomation = (automation: string): string => `automation ${automation}`;

/** A pin on the row of an automation is one on the automation. */
async function withPinsOnAutomations(updates: MarkUpdate[]): Promise<MarkUpdate[]> {
  const index = await openConversationIndex();
  return updates.flatMap((update): MarkUpdate[] => {
    const { pinned, ...others } = update.marks;
    const chat = pinned === undefined ? undefined : index.get(update.id);
    const automation = chat && isRunOfAutomation(chat) ? chat.plannedExecutionId : undefined;
    if (!automation || index.runsOf(automation)?.newest !== update.id) return [update];
    return [{ id: markOfAutomation(automation), marks: { pinned } }, { id: update.id, marks: pinned ? others : update.marks }];
  });
}

interface MarkUpdate { id: string; marks: ChatMarks }

/** Returns the number of the list the change is in. `oldPins`: what this browser had pinned before; taken once. */
export async function changeConversationMarks(
  updates: MarkUpdate[],
  oldPins: string[] = [],
): Promise<number> {
  const [patches, oldPinPatches] = await Promise.all([
    withPinsOnAutomations(updates),
    oldPins.length ? withPinsOnAutomations(oldPins.map(id => ({ id, marks: { pinned: true } }))) : Promise.resolve([]),
  ]);
  await change(currentPerson(), before => {
    const takesOldPins = oldPinPatches.length > 0 && !before.oldPinsTaken;
    const marks = { ...before.marks };
    if (takesOldPins) for (const update of oldPinPatches) patch(marks, firstVersionOf(update.id), update.marks);
    for (const update of patches) patch(marks, firstVersionOf(update.id), update.marks);
    return { ...before, ...(takesOldPins ? { oldPinsTaken: true as const } : {}), marks };
  });
  return touchConversationsInIndex(new Set([...oldPins, ...updates.map(update => update.id)].filter(id => !hasNoChatHere(id))));
}

/** The line on the start page about the chats of other apps is gone for this person. */
export const closeOtherChatsLine = () => change(currentPerson(), marks => ({ ...marks, otherChatsLine: 'gone' }));

/** The person at work here, or whose automation it is, takes part in this chat. Needed only where several people sign in. */
export async function noteOwnChat(chat: string): Promise<void> {
  const person = currentAccountPrincipal()?.userId ?? currentAutomationStarter();
  if (person === undefined) return;
  try {
    await openConversationIndex();
    const id = firstVersionOf(chat);
    const { marks } = await runInWriteChain(fileOf(person), () => ownMarks(person));
    if (marks[id]?.own) return;
    await change(person, before => ({ ...before, marks: { ...before.marks, [id]: { ...before.marks[id], own: true } } }));
  } catch (error) {
    log.warn('Could not note who takes part in a chat. The next answer in it notes it again.', error);
  }
}

/** The chats somebody opened, pinned or put away. */
export async function chatsWithMarks(ids: ReadonlySet<string>): Promise<Set<string>> {
  const found = new Set<string>();
  for (const file of await fs.readdir(marksDir()).catch(() => [])) {
    if (!file.endsWith('.json')) continue;
    const { marks } = known.get(path.join(marksDir(), file))
      ?? JSON.parse(await retryTransientFileOperation(() => fs.readFile(path.join(marksDir(), file), 'utf8'), { label: 'chat-marks-read' })) as PersonMarks;
    for (const id of ids) {
      const { own: _takesPart, ...set } = marks[id] ?? {};
      if (Object.keys(set).length) found.add(id);
    }
  }
  return found;
}

/** Nobody needs marks of chats that are gone for good. */
export async function forgetConversationMarks(ids: ReadonlySet<string>): Promise<void> {
  const files = await fs.readdir(marksDir()).catch(() => []);
  for (const file of files.filter(name => name.endsWith('.json'))) {
    try {
      const { person, marks } = JSON.parse(await fs.readFile(path.join(marksDir(), file), 'utf8')) as PersonMarks;
      if (!Object.keys(marks).some(id => ids.has(id))) continue;
      await change(person, before => ({
        ...before, marks: Object.fromEntries(Object.entries(before.marks).filter(([id]) => !ids.has(id))),
      }));
    } catch (error) {
      log.warn('Could not take the marks of deleted chats out.', error);
    }
  }
}
