import { followAccounts } from '@/backend/services/accounts/store';
import { openConversationIndex, watchConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { helpersBelow, openChats, rowMaker } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks, markOf, newestMarks, type PersonMarks } from '@/backend/execution/flow/conversationMarks';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { isMachineId } from '@/backend/services/fleet/identity';
import { followMachineMatters, machinesThatAsk, mattersOfMachine } from '@/backend/services/fleet/machineMatters';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { chatOfEnd, MISSING, machineInId, type ChatPageWord, type Matter, type MattersAnswer } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { readAhead } from '@/utils/readAhead';
import { bindToCurrentWorkspace, DEFAULT_WORKSPACE, getCurrentWorkspace, listKnownWorkspaceNames, runWithWorkspace } from '@/utils/workspace';
import { failedAutomations } from './failedAutomations';
import { missingMatters } from './missingThings';
import { chatOfMatter, chatsThatAsk, openMattersOf } from './openMatters';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { followWorkspaceChanges, tellChange } from '@/utils/workspaceChanges';

const log = createLogger('backend/services/pendingInputs/matterNews');

interface OpenMatters {
  matters: Matter[];
  /** Whether only the person at this computer sees them, or which ones of them. */
  onlyHere: boolean | ReadonlySet<string>;
  standsFor?: string[];
}

type Turns = 'chats' | typeof MISSING;

type MatterWord = Extract<ChatPageWord, { type: 'matters' }>['data'];

/** Who looks at the open matters. */
export interface MatterViewer {
  /** What a Persona asks is only for the person at this computer. */
  personas: boolean;
  /** What waits on the linked machines is for the person who may use them from here. */
  machines: boolean;
}

/** The open matters of a workspace as they were told last. Every change of them has a number. */
interface MatterNews {
  version: number;
  firstVersion: number;
  matters: Map<string, Matter>;
  /** Of all of them, also of those that ended: the ones only the person at this computer sees. */
  onlyHere: Set<string>;
  changedAt: Map<string, number>;
  listeners: Set<(word: MatterWord) => void>;
  /**
   * One reading after the other, so that an older one never replaces a newer one. What is missing has turns of its own:
   * it takes longer, and no chat that is opened has to wait for it.
   */
  turns: Map<Turns, Promise<unknown>>;
  /** The first look for what is missing. */
  missing?: Promise<void>;
  loaded: boolean;
  /** Chats and linked machines that changed since they were looked at. */
  changed: Set<string>;
  /**
   * What an agent on a linked machine asks and a chat here asks for it: the machine and the end of the matter's id. It
   * is not listed a second time. `endedAt`: the chat here does not ask any more; what the machine says later counts.
   */
  askedHere: Map<string, { chat: string; endedAt?: number }>;
}

declare global {
  var __flujoMatterNews: Map<string, MatterNews> | undefined;
  var __flujoMissingListeners: Set<() => void> | undefined;
}

const everyWorkspace = globalThis.__flujoMatterNews ??= new Map();
const missingListeners = globalThis.__flujoMissingListeners ??= new Set();

function currentNews(): MatterNews {
  const workspace = getCurrentWorkspace();
  let news = everyWorkspace.get(workspace);
  if (!news) {
    const version = Date.now();
    news = {
      version, firstVersion: version, matters: new Map(), onlyHere: new Set(), changedAt: new Map(), listeners: new Set(),
      turns: new Map(), loaded: false, changed: new Set(), askedHere: new Map(),
    };
    everyWorkspace.set(workspace, news);
    lookWhenItChanges(news);
  }
  return news;
}

/** Beside the agents, only a change of these can make something missing or bring it back, not the work of an agent. */
const NAMES_OTHERS: ReadonlySet<string> = new Set([StorageKey.MCP_SERVERS, StorageKey.PLANNED_EXECUTIONS, StorageKey.MODELS, StorageKey.GONE_MODELS]);

/** Whether agents with memory need something else now. Each is also saved when it begins and ends its work. */
function needsOfAgentsWithMemory(): (agent: string | undefined, saved: Persona | undefined) => boolean {
  const known = new Map<string | undefined, string | undefined>();
  return (agent, saved) => {
    const needs = saved && JSON.stringify([saved.name, saved.composition, saved.roleVersionId, saved.lifecycleState === 'disabled']);
    const isSame = needs !== undefined && known.get(agent) === needs;
    known.set(agent, needs);
    return !isSame;
  };
}

function lookWhenItChanges(news: MatterNews): void {
  const lookAtChats = onceForAll(news, 'chats', lookAtChanged);
  const lookAgain = (chatOrMachine: string) => {
    news.changed.add(chatOrMachine);
    lookAtChats();
  };
  watchConversationIndex(lookAgain);
  followMachineMatters(lookAgain);
  const lookForMissing = onceForAll(news, MISSING, lookAtMissing);
  followWorkspaceChanges(topic => { if (topic === 'agents') lookForMissing(); });
  const here = getCurrentWorkspace();
  followAccounts(() => {
    lookForMissing();
    tellChange('automations', here);
  });
  const needSomethingElse = needsOfAgentsWithMemory();
  onStoredChange(({ workspace, collection, id, value }) => {
    if (workspace !== here) return;
    if (NAMES_OTHERS.has(collection)
      || (collection === ENDURING_AGENT_COLLECTIONS.personas && needSomethingElse(id, value as Persona | undefined))) lookForMissing();
  });
}

const inTurn = <Value>(news: MatterNews, turns: Turns, work: (news: MatterNews) => Promise<Value>): Promise<Value> =>
  oneAfterTheOther(news.turns, turns, () => work(news));

/** However often it is called before the turn begins, the turn looks once. */
function onceForAll(news: MatterNews, turns: Turns, look: (news: MatterNews) => Promise<void>): () => void {
  let isWaiting = false;
  return bindToCurrentWorkspace(() => {
    if (isWaiting) return;
    isWaiting = true;
    inTurn(news, turns, () => {
      isWaiting = false;
      return look(news);
    }).catch(error => log.warn('Could not look at what waits for a person. The next change looks again.', error));
  });
}

function tell(news: MatterNews, opened: Matter[], closed: string[]): void {
  const from = news.version;
  news.version += 1;
  for (const id of [...opened.map(matter => matter.id), ...closed]) news.changedAt.set(id, news.version);
  if (news.loaded) for (const listener of [...news.listeners]) listener({ from, version: news.version, opened, closed });
}

/** Takes over what was read of a chat. */
function take(news: MatterNews, chat: string, { matters: read, onlyHere }: OpenMatters): void {
  const now = new Map(read.map(matter => [matter.id, matter]));
  const opened = read.filter(matter => JSON.stringify(news.matters.get(matter.id)) !== JSON.stringify(matter));
  const closed = [...news.matters.keys()].filter(id => chatOfMatter(id) === chat && !now.has(id));
  if (!opened.length && !closed.length) return;
  for (const matter of opened) {
    news.matters.set(matter.id, matter);
    if (onlyHere === true || (onlyHere && onlyHere.has(matter.id))) news.onlyHere.add(matter.id);
    else news.onlyHere.delete(matter.id);
  }
  for (const id of closed) news.matters.delete(id);
  tell(news, opened, closed);
}

async function readAll(news: MatterNews): Promise<void> {
  const known = [...news.matters.keys()].map(chatOfMatter).filter(chat => chat !== MISSING);
  for (const chat of [...await chatsThatAsk(), ...await machinesThatAsk(), ...known]) news.changed.add(chat);
  await lookAtChanged(news);
  news.loaded = true;
}

function noteAskedHere({ askedHere, changed }: MatterNews, chat: string, standsFor: readonly string[] = []): void {
  for (const id of standsFor) {
    if (!askedHere.has(id)) changed.add(chatOfMatter(id));
    askedHere.set(id, { chat });
  }
  for (const [id, asked] of askedHere) if (asked.chat === chat && !standsFor.includes(id)) asked.endedAt ??= Date.now();
}

async function lookAtMachine({ askedHere }: MatterNews, machineId: string): Promise<Matter[]> {
  const { matters, at } = await mattersOfMachine(machineId);
  return matters.filter(({ id, kind }) => {
    const callId = `${machineId}~${id.slice(id.lastIndexOf('~') + 1)}`;
    const asked = kind === 'approval' ? askedHere.get(callId) : undefined;
    if (!asked) return true;
    if (asked.endedAt === undefined || at <= asked.endedAt) return false;
    askedHere.delete(callId);
    return true;
  });
}

async function lookAtMissing(news: MatterNews): Promise<void> {
  try {
    const { version } = news;
    take(news, MISSING, await missingMatters());
    if (news.version !== version) for (const listener of [...missingListeners]) listener();
  } catch (error) {
    log.warn('Could not look for what is missing. The next change looks again.', error);
  }
}

async function lookAt(news: MatterNews, chatOrMachine: string, namesOfApps: typeof shownAppNames): Promise<{ chatOrMachine: string; open: OpenMatters }> {
  const open = isMachineId(chatOrMachine)
    ? { matters: await lookAtMachine(news, chatOrMachine), onlyHere: false }
    : await openMattersOf(chatOrMachine, namesOfApps);
  return { chatOrMachine, open };
}

/**
 * The machines last: what a chat here asks for an agent on a machine decides what the machine still asks. What changes
 * again meanwhile is for the next turn, so that nobody waits for agents that never stop working.
 */
async function lookAtChanged(news: MatterNews): Promise<void> {
  const seen = new Set<string>();
  for (;;) {
    const changed = [...news.changed].filter(chatOrMachine => !seen.has(chatOrMachine));
    if (!changed.length) return;
    const chats = changed.filter(chatOrMachine => !isMachineId(chatOrMachine));
    const looked = new Set(chats.length > 0 ? chats : changed);
    for (const chatOrMachine of looked) {
      seen.add(chatOrMachine);
      news.changed.delete(chatOrMachine);
    }
    let names: ReturnType<typeof shownAppNames> | undefined;
    const namesOfApps = () => names ??= shownAppNames();
    try {
      for await (const { chatOrMachine, open } of readAhead([...looked], each => lookAt(news, each, namesOfApps))) {
        if (!isMachineId(chatOrMachine)) noteAskedHere(news, chatOrMachine, open.standsFor);
        take(news, chatOrMachine, open);
        looked.delete(chatOrMachine);
      }
    } catch (error) {
      for (const chatOrMachine of looked) news.changed.add(chatOrMachine);
      throw error;
    }
  }
}

const firstLookForMissing = (news: MatterNews): Promise<void> => news.missing ??= inTurn(news, MISSING, lookAtMissing);

/** What was deleted in this workspace although something needs it, as it was read last. */
export async function whatIsMissing(viewer: MatterViewer): Promise<Matter[]> {
  const news = currentNews();
  await firstLookForMissing(news);
  const isSeen = seenBy(news, viewer);
  return [...news.matters.values()].filter(({ id }) => chatOfMatter(id) === MISSING && isSeen(id));
}

/** Hears when something begins or ceases to be missing, in every workspace that somebody asked about. */
export function followMissing(listener: () => void): () => void {
  missingListeners.add(listener);
  return () => { missingListeners.delete(listener); };
}

/** Starts to follow the open matters. Until then nobody needs their numbers. */
async function openNews(): Promise<MatterNews> {
  const news = currentNews();
  if (news.loaded) {
    if (news.changed.size) await inTurn(news, 'chats', lookAtChanged);
    return news;
  }
  void firstLookForMissing(news);
  await inTurn(news, 'chats', async () => {
    if (!news.loaded) await readAll(news);
  });
  return news;
}

/**
 * The same for who opens one chat. After a start that chat is looked at by itself, with its helpers, and nobody waits for
 * the questions of all the others: they follow with later numbers. Once all were looked at, theirs is the newer look.
 */
async function openNewsOf(chat: string): Promise<MatterNews> {
  const news = currentNews();
  if (news.loaded) return openNews();
  void openNews().catch(error => log.warn('Could not look at what waits for a person. The next one who asks looks again.', error));
  const chats = await openConversationIndex(chat);
  for (const id of [chat, ...helpersBelow(chats, [chat])]) {
    const open = await openMattersOf(id, shownAppNames);
    if (!news.loaded) take(news, id, open);
  }
  return news;
}

/** With up to when this person has seen that a chat could not finish, here or on its machine. */
const seenIn = (marks: PersonMarks) => (matter: Matter): Matter => {
  const chat = chatOfEnd(matter.id);
  return chat === undefined ? matter : { ...matter, seenAt: Math.max(markOf(marks, chat)?.seenAt ?? marks.since, matter.seenAt ?? 0) };
};

const seenBy = (news: MatterNews, { personas, machines }: MatterViewer) => (id: string) =>
  machineInId(id) ? machines : personas || !news.onlyHere.has(id);

const longestWaitingFirst = (a: Matter, b: Matter) => a.askedAt - b.askedAt || a.id.localeCompare(b.id);

/** Everything that waits for a person now, read anew from every chat, and the number it was read at. */
export async function listOpenMatters(viewer: MatterViewer): Promise<MattersAnswer> {
  const news = currentNews();
  await Promise.all([inTurn(news, 'chats', readAll), inTurn(news, MISSING, lookAtMissing)]);
  const isSeen = seenBy(news, viewer);
  const { version } = news;
  const open = [...news.matters.values()];
  return {
    version,
    matters: open.filter(matter => isSeen(matter.id)).sort(longestWaitingFirst).map(seenIn(await loadConversationMarks())),
  };
}

/** The same of every workspace for a linked machine, with the automations that could not finish. A workspace that cannot be read does not hide the others. */
export async function listMattersOfEveryWorkspace(viewer: MatterViewer): Promise<MattersAnswer> {
  const lists = await Promise.all((await listKnownWorkspaceNames()).map(workspace => runWithWorkspace(workspace, async () => {
    try {
      const [open, failed, chats, marks] = await Promise.all([
        listOpenMatters(viewer), failedAutomations(viewer.personas), openChats(viewer.personas), loadConversationMarks(),
      ]);
      const rowOf = rowMaker(chats, marks);
      const isQuiet = ({ chat }: Matter) => chats.get(chat) !== undefined && rowOf(chat).automation?.isQuiet === true;
      const matters = [...open.matters.filter(matter => !isQuiet(matter)), ...failed];
      return workspace === DEFAULT_WORKSPACE ? matters : matters.map(matter => ({ ...matter, workspace }));
    } catch (error) {
      log.warn('Could not list what waits for a person in a workspace', { workspace, error });
      return [];
    }
  })));
  return { version: currentNews().version, matters: lists.flat() };
}

/** Returns the number at which it is told that somebody has seen these chats of linked machines. */
export async function tellSeen(chats: ReadonlySet<string>): Promise<number> {
  const news = await openNews();
  const seen = [...news.matters.values()].filter(({ id }) => chats.has(chatOfEnd(id) ?? ''));
  if (seen.length) tell(news, seen, []);
  return news.version;
}

/** The number at which the last changes of these chats are in. */
export async function mattersVersionAfter(chats: Iterable<string>): Promise<number> {
  const news = await openNews();
  const changed = new Set(chats);
  if (changed.delete(MISSING)) await inTurn(news, MISSING, lookAtMissing);
  await inTurn(news, 'chats', async () => {
    for (const chat of changed) news.changed.add(chat);
    await lookAtChanged(news);
  });
  return news.version;
}

export interface MatterView {
  readonly version: number;
  /** What is open in this chat, or in it for the chat it helps. */
  of(chat: string): Matter[];
  all(): Matter[];
  /** What waits on the linked machines. */
  onMachines(): Matter[];
  /** What changed after this number, or undefined when that is not known any more. */
  since(version: number): MatterWord | undefined;
  watch(listener: (word: MatterWord) => void): () => void;
}

/** The open matters as they are told. Read what belongs together in one go. `chat`: only what is open there is needed. */
export async function followMatters(viewer: MatterViewer, chat?: string): Promise<MatterView> {
  const news = await (chat === undefined ? openNews() : openNewsOf(chat));
  const isSeen = seenBy(news, viewer);
  const marks = await loadConversationMarks();
  const which = (isMeant: (matter: Matter) => boolean) => [...news.matters.values()].filter(matter => isSeen(matter.id) && isMeant(matter));
  const seenOf = (word: MatterWord): MatterWord => ({
    ...word, opened: word.opened.filter(matter => isSeen(matter.id)).map(seenIn(newestMarks(marks))), closed: word.closed.filter(isSeen),
  });
  return {
    get version() { return news.version; },
    of: chat => which(matter => matter.chat === chat || matter.helper === chat).sort(longestWaitingFirst).map(seenIn(newestMarks(marks))),
    all: () => which(() => true).sort(longestWaitingFirst).map(seenIn(newestMarks(marks))),
    onMachines: () => which(matter => machineInId(matter.id) !== undefined).map(seenIn(newestMarks(marks))),
    since(from) {
      if (from < news.firstVersion || from > news.version) return undefined;
      const changed = [...news.changedAt].flatMap(([id, at]) => at > from ? [id] : []);
      return seenOf({
        from, version: news.version,
        opened: changed.flatMap(id => news.matters.get(id) ?? []),
        closed: changed.filter(id => !news.matters.has(id)),
      });
    },
    watch(listener) {
      const pass = (word: MatterWord) => listener(seenOf(word));
      news.listeners.add(pass);
      return () => { news.listeners.delete(pass); };
    },
  };
}
