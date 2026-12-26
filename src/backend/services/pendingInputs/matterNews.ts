import { watchConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { isMachineId } from '@/backend/services/fleet/identity';
import { followMachineMatters, machinesThatAsk, mattersOfMachine } from '@/backend/services/fleet/machineMatters';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { MISSING, machineInId, type ChatPageWord, type Matter, type MattersAnswer } from '@/shared/types/chatPage';
import type { ChangeTopic } from '@/shared/types/changes';
import { createLogger } from '@/utils/logger';
import { readAhead } from '@/utils/readAhead';
import { bindToCurrentWorkspace, DEFAULT_WORKSPACE, getCurrentWorkspace, listKnownWorkspaceNames, runWithWorkspace } from '@/utils/workspace';
import { missingMatters } from './missingThings';
import { chatOfMatter, chatsThatAsk, openMattersOf } from './openMatters';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';

const log = createLogger('backend/services/pendingInputs/matterNews');

interface OpenMatters {
  matters: Matter[];
  /** Whether only the person at this computer sees them, or which ones of them. */
  onlyHere: boolean | ReadonlySet<string>;
  standsFor?: string[];
}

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
  /** One reading after the other, so that an older one never replaces a newer one. */
  turns: Map<string, Promise<unknown>>;
  loaded: boolean;
  /** Chats, linked machines and what is missing, when they changed since they were looked at. */
  changed: Set<string>;
  /**
   * What an agent on a linked machine asks and a chat here asks for it: the machine and the end of the matter's id. It
   * is not listed a second time. `endedAt`: the chat here does not ask any more; what the machine says later counts.
   */
  askedHere: Map<string, { chat: string; endedAt?: number }>;
}

declare global {
  var __flujoMatterNews: Map<string, MatterNews> | undefined;
}

const everyWorkspace = globalThis.__flujoMatterNews ??= new Map();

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

/** A change of these may bring back what is missing, or make something missing. */
const NAMES_OTHERS: ReadonlySet<ChangeTopic> = new Set(['agents', 'automations', 'personas', 'servers']);

function lookWhenItChanges(news: MatterNews): void {
  const lookAgain = bindToCurrentWorkspace((chatOrMachine: string) => {
    news.changed.add(chatOrMachine);
    void inTurn(news, () => lookAtChanged(news))
      .catch(error => log.warn('Could not look at what waits for a person. The next change looks again.', error));
  });
  watchConversationIndex(lookAgain);
  followMachineMatters(lookAgain);
  followWorkspaceChanges(topic => { if (NAMES_OTHERS.has(topic)) lookAgain(MISSING); });
}

const inTurn = <Value>(news: MatterNews, work: () => Promise<Value>): Promise<Value> => oneAfterTheOther(news.turns, 'look', work);

/** Takes over what was read of a chat. */
function take(news: MatterNews, chat: string, { matters: read, onlyHere }: OpenMatters): void {
  const now = new Map(read.map(matter => [matter.id, matter]));
  const opened = read.filter(matter => JSON.stringify(news.matters.get(matter.id)) !== JSON.stringify(matter));
  const closed = [...news.matters.keys()].filter(id => chatOfMatter(id) === chat && !now.has(id));
  if (!opened.length && !closed.length) return;
  const from = news.version;
  news.version += 1;
  for (const matter of opened) {
    news.matters.set(matter.id, matter);
    if (onlyHere === true || (onlyHere && onlyHere.has(matter.id))) news.onlyHere.add(matter.id);
    else news.onlyHere.delete(matter.id);
  }
  for (const id of closed) news.matters.delete(id);
  for (const id of [...opened.map(matter => matter.id), ...closed]) news.changedAt.set(id, news.version);
  if (news.loaded) for (const listener of [...news.listeners]) listener({ from, version: news.version, opened, closed });
}

async function readAll(news: MatterNews): Promise<void> {
  for (const chat of [MISSING, ...await chatsThatAsk(), ...await machinesThatAsk(), ...[...news.matters.keys()].map(chatOfMatter)]) news.changed.add(chat);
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

async function lookAtMissing({ matters, onlyHere }: MatterNews): Promise<OpenMatters> {
  try {
    return await missingMatters(id => matters.get(id)?.askedAt);
  } catch (error) {
    log.warn('Could not look for what is missing. The next change looks again.', error);
    return { matters: [...matters.values()].filter(({ kind, machine }) => kind === 'missing' && !machine), onlyHere };
  }
}

async function lookAt(news: MatterNews, chatOrMachine: string, namesOfApps: typeof shownAppNames): Promise<{ chatOrMachine: string; open: OpenMatters }> {
  if (chatOrMachine === MISSING) return { chatOrMachine, open: await lookAtMissing(news) };
  const open = isMachineId(chatOrMachine)
    ? { matters: await lookAtMachine(news, chatOrMachine), onlyHere: false }
    : await openMattersOf(chatOrMachine, namesOfApps);
  return { chatOrMachine, open };
}

/** The machines last: what a chat here asks for an agent on a machine decides what the machine still asks. */
async function lookAtChanged(news: MatterNews): Promise<void> {
  while (news.changed.size > 0) {
    const chats = [...news.changed].filter(chatOrMachine => !isMachineId(chatOrMachine));
    const looked = new Set(chats.length > 0 ? chats : news.changed);
    for (const chatOrMachine of looked) news.changed.delete(chatOrMachine);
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

/** Starts to follow the open matters. Until then nobody needs their numbers. */
async function openNews(): Promise<MatterNews> {
  const news = currentNews();
  if (news.loaded) {
    if (news.changed.size) await inTurn(news, () => lookAtChanged(news));
    return news;
  }
  await inTurn(news, async () => {
    if (!news.loaded) await readAll(news);
  });
  return news;
}

const seenBy = (news: MatterNews, { personas, machines }: MatterViewer) => (id: string) =>
  machineInId(id) ? machines : personas || !news.onlyHere.has(id);

const longestWaitingFirst = (a: Matter, b: Matter) => a.askedAt - b.askedAt || a.id.localeCompare(b.id);

/** Everything that waits for a person now, read anew from every chat, and the number it was read at. */
export async function listOpenMatters(viewer: MatterViewer): Promise<MattersAnswer> {
  const news = currentNews();
  await inTurn(news, () => readAll(news));
  const isSeen = seenBy(news, viewer);
  return {
    version: news.version,
    matters: [...news.matters.values()].filter(matter => isSeen(matter.id)).sort(longestWaitingFirst),
  };
}

/** The same of every workspace, for a linked machine. A workspace that cannot be read does not hide the others. */
export async function listMattersOfEveryWorkspace(viewer: MatterViewer): Promise<MattersAnswer> {
  const lists = await Promise.all((await listKnownWorkspaceNames()).map(workspace => runWithWorkspace(workspace, async () => {
    try {
      const { matters } = await listOpenMatters(viewer);
      return workspace === DEFAULT_WORKSPACE ? matters : matters.map(matter => ({ ...matter, workspace }));
    } catch (error) {
      log.warn('Could not list what waits for a person in a workspace', { workspace, error });
      return [];
    }
  })));
  return { version: currentNews().version, matters: lists.flat() };
}

/** The number at which the last changes of these chats are in. */
export async function mattersVersionAfter(chats: Iterable<string>): Promise<number> {
  const news = await openNews();
  await inTurn(news, async () => {
    for (const chat of chats) news.changed.add(chat);
    await lookAtChanged(news);
  });
  return news.version;
}

export interface MatterView {
  readonly version: number;
  /** What is open in this chat, or in it for the chat it helps. */
  of(chat: string): Matter[];
  /** What waits on the linked machines. */
  onMachines(): Matter[];
  /** What changed after this number, or undefined when that is not known any more. */
  since(version: number): MatterWord | undefined;
  watch(listener: (word: MatterWord) => void): () => void;
}

/** The open matters as they are told. Read what belongs together in one go. */
export async function followMatters(viewer: MatterViewer): Promise<MatterView> {
  const news = await openNews();
  const isSeen = seenBy(news, viewer);
  const seenOf = (word: MatterWord): MatterWord =>
    ({ ...word, opened: word.opened.filter(matter => isSeen(matter.id)), closed: word.closed.filter(isSeen) });
  return {
    get version() { return news.version; },
    of: chat => [...news.matters.values()].filter(matter => isSeen(matter.id) && (matter.chat === chat || matter.helper === chat))
      .sort(longestWaitingFirst),
    onMachines: () => [...news.matters.values()].filter(matter => machineInId(matter.id) && isSeen(matter.id)),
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
      const tell = (word: MatterWord) => listener(seenOf(word));
      news.listeners.add(tell);
      return () => { news.listeners.delete(tell); };
    },
  };
}
