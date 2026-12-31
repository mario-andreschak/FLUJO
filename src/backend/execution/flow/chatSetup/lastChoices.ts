// What each person chose last in a chat of their own. Their next new chat begins with it.
import isEmpty from 'lodash/isEmpty';
import omit from 'lodash/omit';
import pickBy from 'lodash/pickBy';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { personAtWork } from '@/backend/services/approvals/permissions';
import { folderToShow } from '@/backend/services/projects/chatFolder';
import type { ApprovalLevel } from '@/shared/types/approval';
import type { ChatSetup, OneAnswerer } from '@/shared/types/chatPage';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import type { MeetingPlan } from '@/shared/types/meeting';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { DamagedFileError, loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { workspaceCacheKey } from '@/utils/workspace';
import { openConversationIndex, openWholeConversationIndex, watchConversationIndex } from '../conversationIndex';
import type { SharedState } from '../types';

const log = createLogger('backend/execution/flow/chatSetup/lastChoices');

export interface LastChoices {
  answerer?: OneAnswerer;
  /** `null`: no folder. */
  folder?: string | null;
  level?: ApprovalLevel;
  meeting?: MeetingPlan;
}

interface Stored {
  /** Since when FLUJO keeps this. */
  since: number;
  /** There were chats before that, from a FLUJO in which nobody could choose when it asks. */
  hadChats: boolean;
  people: Record<string, LastChoices>;
}

type Chat = Pick<SharedState, 'source' | 'parentConversationId' | 'broughtIn' | 'plannedExecutionId' | 'createdAt' | 'begunBy'>;

const isAPersonsChat = ({ source, parentConversationId, broughtIn, plannedExecutionId }: Chat | ConversationSummary): boolean => (!source || source === 'chat') && !parentConversationId && !plannedExecutionId && !broughtIn;

const nothingKnown = (): Stored => ({ since: Date.now(), hadChats: false, people: {} });

const host = globalThis as typeof globalThis & { __flujoFirstLookAtChoices?: Map<string, Stored> };
/** What was found before the first new chat, as long as it is not saved: later the new chats would count as earlier ones. */
const firstLooks = host.__flujoFirstLookAtChoices ??= new Map();
const thisWorkspace = () => workspaceCacheKey('last-choices');

/** Mostly one of the newest chats says so, and nobody waits until all are read. */
async function areThereChats(): Promise<boolean> {
  const chats = await openConversationIndex();
  const hasPersonsChat = () => [...chats.ids()].some((id) => {
    const chat = chats.get(id);
    return chat !== undefined && isAPersonsChat(chat);
  });
  if (hasPersonsChat() || !chats.isReading) return hasPersonsChat();
  return new Promise<boolean>((resolve) => {
    const stop = watchConversationIndex((id) => {
      const chat = chats.get(id);
      if (chat && isAPersonsChat(chat)) {
        stop();
        resolve(true);
      }
    });
    if (hasPersonsChat()) {
      stop();
      resolve(true);
      return;
    }
    void openWholeConversationIndex().finally(() => {
      stop();
      resolve(hasPersonsChat());
    });
  });
}

async function begin(): Promise<Stored> {
  const found = firstLooks.get(thisWorkspace()) ?? { ...nothingKnown(), hadChats: await areThereChats() };
  firstLooks.set(thisWorkspace(), found);
  return found;
}

const load = () => loadItem<Stored | null>(StorageKey.LAST_CHOICES, null).catch((error: unknown) => {
  if (!(error instanceof DamagedFileError)) throw error;
  log.error('What people chose last is damaged; their next chats begin as for somebody new', error);
  return nothingKnown();
});

const change = (next: (now: Stored) => Stored) => runInWriteChain('last-choices', async () => {
  const changed = next(await load() ?? await begin());
  await saveItem(StorageKey.LAST_CHOICES, changed);
  firstLooks.delete(thisWorkspace());
  return changed;
});

/** Always has an answer: no chat may wait for this file. */
async function read(): Promise<Stored> {
  try {
    return await load() ?? await change((now) => now);
  } catch (error) {
    log.error('What people chose last cannot be read or saved right now', error);
    return firstLooks.get(thisWorkspace()) ?? nothingKnown();
  }
}

/** Notes whether there were chats before FLUJO kept these choices, while no new one is there yet. */
export async function noteWhoWasHere(): Promise<void> { await read(); }

/** Whether this person used FLUJO when nobody could choose yet when it asks. */
async function wasHereBefore({ since, hadChats }: Stored): Promise<boolean> {
  const principal = currentAccountPrincipal();
  if (!hadChats || !principal) return hadChats;
  const state = await loadAccountsState();
  return state.mode === 'on' && state.accounts.users.some(({ id, createdAt }) => id === principal.userId && createdAt < since);
}

/** `isFromBefore`: this person worked here before there were these choices, and has not made one since. */
export async function lastChoices(): Promise<LastChoices & { isFromBefore: boolean }> {
  const stored = await read();
  const mine = stored.people[personAtWork()] ?? {};
  return { ...mine, isFromBefore: mine.level === undefined && await wasHereBefore(stored) };
}

/** Without an answerer the next new chat begins with the AI for new chats again. */
export async function rememberChoices(news: LastChoices): Promise<void> {
  const person = personAtWork();
  await change((now) => ({ ...now, people: { ...now.people, [person]: { ...now.people[person], ...news } } }));
}

/** The folder itself where a chat works in a separate copy of it. While Git cannot tell that, the one from before stays. */
async function folderToRemember(folder: ChatSetup['folder']): Promise<Pick<LastChoices, 'folder'>> {
  try {
    return { folder: (await folderToShow(folder?.path, 'main'))?.path ?? null };
  } catch (error) {
    log.warn('The next new chat begins without this folder', error);
    return {};
  }
}

/** With the newest version of an agent. */
async function choicesOf({ answerer, folder, level, meeting }: Partial<ChatSetup>): Promise<LastChoices> {
  return {
    ...(answerer && answerer.kind !== 'meeting' ? { answerer: { kind: answerer.kind, id: answerer.id, name: answerer.name } } : {}),
    ...await folderToRemember(folder),
    ...(level ? { level } : {}),
    ...(meeting ? { meeting: omit(meeting, 'parentMeetingId') } : {}),
  };
}

/** This person began a chat like this. A meeting says nothing about when a chat asks. */
export const rememberNewChat = async ({ level, ...setup }: ChatSetup): Promise<void> =>
  rememberChoices(await choicesOf(setup.meeting ? setup : { ...setup, level }));

/** This person changed one of these in a chat. It counts for their next new chat when they began this one too. */
export async function rememberChangeOf(chat: Chat, before: ChatSetup, after: ChatSetup): Promise<void> {
  const person = personAtWork();
  const isFromBefore = async () => person === 'workspace-owner' && (chat.createdAt ?? 0) < (await read()).since;
  if (!isAPersonsChat(chat) || !(chat.begunBy === undefined ? await isFromBefore() : chat.begunBy === person)) return;
  const changed = {
    answerer: after.answerer.id !== before.answerer.id,
    folder: after.folder?.path !== before.folder?.path,
    level: after.level !== before.level,
  };
  const news = pickBy(await choicesOf(after), (_choice, name) => changed[name as keyof typeof changed]);
  if (!isEmpty(news)) await rememberChoices(news);
}
