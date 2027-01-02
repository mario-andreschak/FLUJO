import compact from 'lodash/compact';
import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import minBy from 'lodash/minBy';
import orderBy from 'lodash/orderBy';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import sortBy from 'lodash/sortBy';
import { choosesConversationsInList, exposeExecutionConversationInList } from '@/backend/execution/extensions';
import { listAllPendingQuestions } from '@/backend/services/questionRegistry';
import { TRASH_RETENTION_MS } from '@/backend/services/trash';
import { currentAgentNameOf, openListedAgents, openListedPersonas } from '@/backend/services/flow/listedAgents';
import { isAutomationGone, listedAutomation, openListedAutomations, type ListedAutomation } from '@/backend/services/scheduler/listedAutomations';
import { localDay, startOfDay } from '@/backend/services/statistics/timeZones';
import { openWaitingNotes, suggestedAt, waitingNotesByChat } from '@/backend/services/pendingInputs/waitingNotes';
import { listAllPendingElicitations, listPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import {
  chatGroupOf,
  chatTimeOf,
  compareChats,
  groupChats,
  countNews,
  isInChatList,
  newsMarksOf,
  type ChatFilterChoices,
  type ChatGroup,
  type ChatHelper,
  type ChatListAnswer,
  type ChatListQuery,
  type ConversationListItem,
  type ChatVersion,
  type RunInList,
} from '@/shared/types/chatPage';
import { chatGroupIn, readSections, SECTION_SETTINGS, sectionsAskedFor, type Calendar, type GroupBy, type Grouping, type SectionsPage } from '@/shared/chat/chatSections';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { isTimeZone, ownTimeZone } from '@/utils/shared/timeZone';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import { chatRunOf } from './chatWork';
import { isBeginningAgain, isHeldBeforeItBegan, waitsForItsTurn } from '@/shared/chatRun';
import { conversationActivity, openConversationIndex, openWholeConversationIndex, type RunsOfAutomation } from './conversationIndex';
import { loadConversationMarks, markOf, markOfAutomation, newestMarks, signedInPerson, type PersonMarks } from './conversationMarks';
import { getConversationStates } from './conversationStateRegistry';
import { deletedConversations, type DeletedConversation } from './conversationTrash';
import { peopleOfChats } from './peopleOfChats';
import { executionEventBus } from './engine/ExecutionEventBus';
import { isInterruptedRun } from './interruptedRun';
import { delegatedHumanTasks } from './humanTask';
import { hasAllAnswers } from './pendingInputs';
import { isPersonaOwnedConversationState } from './personaConversationOwnership';
import { hasRunHere } from './runsHere';
import { humanWaitOfChild } from './subflowHumanWait';
import type { SharedState } from './types';
import { lineOf } from '@/shared/utils/lineOf';
import { createLogger } from '@/utils/logger';
import { inShortTurns, shortTurn } from '@/utils/shortTurn';
import { chatAboveOf, conversationSidebarTitle, isRunOfAutomation, savedWaitOf, waitOfCall, waitOfQuestions, type ChatWait } from './summarizeConversation';
import { teamOfChat } from './teamsOfChats';
import { listLiveApprovals, listPendingToolCalls } from './toolApprovalRegistry';

const log = createLogger('backend/execution/flow/conversationList');

/** Which chats somebody may see, and which chat is the helper of which. */
export interface Chats {
  readonly version: number;
  readonly isReading: boolean;
  get(id: string): ConversationSummary | undefined;
  /** The chat is there, but not for this caller. */
  isHidden(id: string): boolean;
  helpersOf(id: string): Iterable<string>;
  /** The versions of a chat this caller may see, the oldest first. Most chats have only one. */
  versionsOf(id: string): readonly string[];
  runsOf(automation: string): RunsOfAutomation | undefined;
  ids(): Iterable<string>;
  /** Asks again whether chats that are new may be shown. */
  learn(ids: Iterable<string>): Promise<void>;
}

/** The helpers whose Human steps this chat waits for have their answers. */
function haveHelpersAnswers(chat: SharedState): boolean {
  const steps = delegatedHumanTasks(chat);
  return chat.status === 'awaiting_tool_approval' && steps.length > 0 && steps.every(({ conversationId }) => {
    const helper = getConversationStates().get(conversationId);
    return helper !== undefined && !humanWaitOfChild(helper, conversationId);
  });
}

/** The saved summary with what is true at this moment. A saved "running" that nobody works on was interrupted. */
export function conversationNow(summary: ConversationSummary): ConversationSummary {
  const live = getConversationStates().get(summary.id);
  const run = chatRunOf(summary.id);
  const beginsAgain = isBeginningAgain(run) || (isHeldBeforeItBegan(run) && summary.waitingFor === undefined);
  const saved = live?.status ?? summary.status;
  const answered = live !== undefined && (hasAllAnswers(live) || haveHelpersAnswers(live));
  const recovery = beginsAgain || waitsForItsTurn(run) ? undefined : live?.recovery ?? summary.recovery;
  // The run of a FLUJO that is gone goes on by itself soon (goOnAfterRestart).
  const runIsGone = saved === 'running' && !hasRunHere(summary.id) && !isInterruptedRun({ status: saved, recovery })
    && (!live || executionEventBus.currentSeq(summary.id) === 0);
  const { lastError, waitingFor, waitingSince, waitingText, waitingAbout, resumesAt, finishedAt, ...rest } = summary;
  const waits: ChatWait = waitingFor || !live || saved === 'error' ? { waitingFor, waitingSince, waitingText, waitingAbout, resumesAt } : savedWaitOf(live);
  const goesOn = answered || beginsAgain || waits.resumesAt !== undefined;
  const status = goesOn ? 'running' : !runIsGone ? saved : waits.waitingFor ? 'awaiting_tool_approval' : 'error';
  const stopped = isStoppedConversation({ status, isCancelled: live?.isCancelled, recovery });
  return {
    ...rest,
    title: live ? conversationSidebarTitle(live, summary.title) : summary.title,
    flowId: live?.flowId ?? summary.flowId,
    status,
    updatedAt: live?.updatedAt ?? summary.updatedAt,
    lastUserMessageAt: live?.lastUserMessageAt ?? summary.lastUserMessageAt ?? null,
    source: live?.source ?? summary.source ?? null,
    plannedExecutionId: live?.plannedExecutionId ?? summary.plannedExecutionId ?? null,
    parentConversationId: (live && chatAboveOf(live)) ?? summary.parentConversationId ?? null,
    rootConversationId: live?.rootConversationId ?? summary.rootConversationId ?? null,
    sessionKey: live?.subflowLane?.sessionKey ?? summary.sessionKey,
    sessionIdentity: live?.subflowLane?.sessionIdentity ?? summary.sessionIdentity,
    recovery,
    ...(live?.personaArchived ? { personaArchived: true as const } : {}),
    ...(!stopped && !beginsAgain && lastError ? { lastError } : {}),
    ...(!stopped && finishedAt && (status === 'completed' || status === 'error' || status === 'capped') ? { finishedAt } : {}),
    ...(status === 'awaiting_tool_approval' || waits.resumesAt !== undefined || waits.waitingFor === 'program' || (status === 'error' && !stopped && waits.waitingFor === 'decision') ? waits : {}),
  };
}

function chatsOf(
  source: Pick<Chats, 'version' | 'isReading' | 'get' | 'helpersOf' | 'versionsOf' | 'runsOf' | 'ids'>,
  personas: boolean,
): Chats {
  const refused = new Set<string>();
  const hidden = (summary: ConversationSummary) => summary.executionExtensionOwned || refused.has(summary.id)
    || (!personas && (summary.personaOwned || isPersonaOwnedConversationState(getConversationStates().get(summary.id))));
  return {
    get version() { return source.version; },
    get isReading() { return source.isReading; },
    get(id) {
      const summary = source.get(id);
      return summary && !hidden(summary) ? summary : undefined;
    },
    isHidden(id) {
      const summary = source.get(id);
      return summary !== undefined && Boolean(hidden(summary));
    },
    helpersOf: source.helpersOf,
    versionsOf(id) { return source.versionsOf(id).filter(version => this.get(version)); },
    runsOf: source.runsOf,
    *ids() { for (const id of source.ids()) if (this.get(id)) yield id; },
    async learn(ids) {
      if (!choosesConversationsInList()) return refused.clear();
      for (const id of ids) {
        await shortTurn();
        if (await exposeExecutionConversationInList(id)) refused.delete(id);
        else refused.add(id);
      }
    },
  };
}

/**
 * The chats a caller may see. `personas`: the owner at this machine also sees the chats of Personas. `chat`: the one
 * it is about. After a start the notes that wait for the person take the longest, so they follow as changes.
 */
export async function openChats(personas: boolean, chat?: string): Promise<Chats> {
  void openWaitingNotes().catch((error) => log.warn('Could not read which notes wait for the person; the list goes on without them', error));
  const [index] = await Promise.all([
    openConversationIndex(chat),
    openListedAgents().catch((error) => log.warn('Could not read what the agents are called now; the list goes on without them', error)),
    openListedAutomations().catch((error) => log.warn('Could not read what the automations told last; the list goes on without it', error)),
  ]);
  const chats = chatsOf(index, personas);
  await chats.learn(index.ids());
  return chats;
}

/** One chat, when it is there and this caller may see it. */
export async function openChat(id: string, personas: boolean): Promise<ConversationSummary | undefined> {
  const chats = chatsOf(await openConversationIndex(), personas);
  await chats.learn([id]);
  return chats.get(id);
}

/** The chats in the trash. Only what was deleted together still belongs together. */
async function openDeletedChats(personas: boolean): Promise<{ chats: Chats; deleted: ReadonlyMap<string, DeletedConversation> }> {
  const [deleted] = await Promise.all([
    deletedConversations(),
    openListedAgents().catch((error) => log.warn('Could not read what the agents are called now; the list goes on without them', error)),
  ]);
  const helpers = new Map<string, string[]>();
  const versions = groupBy([...deleted.values()].map(({ summary }) => summary), summary => summary.versionOf?.first ?? summary.id);
  for (const [id, { summary, deletedAt }] of deleted) {
    const parent = summary.parentConversationId;
    if (parent && deleted.get(parent)?.deletedAt === deletedAt) helpers.set(parent, [...helpers.get(parent) ?? [], id]);
  }
  return {
    deleted,
    chats: chatsOf({
      version: 0, isReading: false, get: id => deleted.get(id)?.summary, helpersOf: id => helpers.get(id) ?? [],
      versionsOf: id => sortBy(versions[deleted.get(id)?.summary.versionOf?.first ?? id], 'createdAt').map(summary => summary.id),
      runsOf: () => undefined, ids: () => deleted.keys(),
    }, personas),
  };
}

/**
 * Of the versions of a chat the list has one: the one that asks the person something, else one at work, else where they wrote
 * last. One without the corrected message is only what stood before it, so any other comes first.
 */
function shownVersion(chats: Chats, id: string): string {
  const versions = chats.versionsOf(id);
  if (versions.length < 2) return id;
  const places = versions.map(version => {
    const { status, versionOf, lastUserMessageAt, updatedAt } = conversationNow(chats.get(version)!);
    return {
      version,
      asks: status === 'awaiting_tool_approval',
      works: status === 'running' || waitsForItsTurn(chatRunOf(version)),
      isWritten: !versionOf || versionOf.message !== undefined,
      writtenAt: lastUserMessageAt ?? updatedAt,
    };
  });
  return orderBy(places, ['asks', 'works', 'isWritten', 'writtenAt'], ['desc', 'desc', 'desc', 'desc'])[0].version;
}

/** The chat this one is shown under: the version of it that stands in the list. A helper whose chat is gone stands on its own. */
export function rootOf(chats: Chats, id: string): string | undefined {
  if (!chats.get(id)) return undefined;
  const way = [id];
  for (;;) {
    const parent = chats.get(way[way.length - 1])?.parentConversationId;
    if (!parent || !chats.get(parent)) return shownVersion(chats, way[way.length - 1]);
    const loop = way.indexOf(parent);
    if (loop >= 0) return way.slice(loop).sort()[0];
    way.push(parent);
  }
}

/** All helpers of these chats, and their helpers. */
export function helpersBelow(chats: Pick<Chats, 'get' | 'helpersOf'>, ids: Iterable<string>): string[] {
  const found = new Set(ids);
  const own = found.size;
  for (const id of found) for (const helper of chats.helpersOf(id)) if (chats.get(helper)) found.add(helper);
  return [...found].slice(own);
}

/** A chat is deleted with all its versions. */
export const withVersions = (chats: Pick<Chats, 'versionsOf'>, ids: readonly string[]): string[] =>
  [...new Set(ids.flatMap(id => [id, ...chats.versionsOf(id)]))];

/** What is asked right now, from the places that hold the open questions. The one that waits longest stands in the list. */
function openQuestions(): Map<string, ChatWait> {
  const found = new Map<string, ChatWait & { waitingSince: number }>();
  const add = (
    id: string, waitingFor: NonNullable<ChatWait['waitingFor']>, waitingSince: number, asks: Omit<ChatWait, 'waitingFor' | 'waitingSince'>,
  ) => {
    const known = found.get(id);
    if (!known || known.waitingSince > waitingSince) found.set(id, { waitingFor, waitingSince, ...asks });
  };
  const saying = (text: unknown) => {
    const waitingText = lineOf(text);
    return waitingText ? { waitingText } : {};
  };
  for (const { conversationId, createdAt, questions } of listAllPendingQuestions()) {
    add(conversationId, 'question', createdAt, questions.length ? waitOfQuestions(questions) : {});
  }
  for (const form of listAllPendingElicitations()) {
    const asked = listPendingElicitations(form.conversationId).find(item => item.elicitationId === form.elicitationId);
    add(form.conversationId, 'form', form.createdAt, saying(asked?.message));
  }
  for (const { conversationId, createdAt, toolCall } of listLiveApprovals()) {
    const held = listPendingToolCalls(conversationId).find(({ id }) => id === toolCall.id);
    add(conversationId, 'approval', createdAt, held ? waitOfCall(getConversationStates().get(conversationId), held) : {});
  }
  return found;
}

function shownSource(source: ConversationSummary['source']): ConversationListItem['source'] {
  switch (source) {
    case 'trigger': return 'schedule';
    case 'mcp': return 'api';
    case 'chat': case 'api': case 'schedule': case 'subflow': case 'meeting': return source;
    default: return null;
  }
}

/** The run of an automation: the automation as the list knows it, its newest run, and whether the person pinned it. */
interface RunOf {
  automation: ListedAutomation | undefined;
  newest: string;
  isGone: boolean;
  /** The run that is at work while this one has the newest answer. */
  atWork: string | undefined;
  isPinned: boolean;
}

function runInList(id: string, { hasPerson }: ConversationSummary, { automation, newest, atWork, isGone }: RunOf, askedAt: number | undefined): RunInList {
  const { tell = 'always', isFrequent, last, restsSince } = automation ?? {};
  const isQuiet = askedAt !== undefined && (isGone || (restsSince !== undefined && askedAt <= restsSince));
  const { answer, hasTrouble } = last?.chat === id ? last : {};
  return {
    tell, newest,
    ...(atWork ? { atWork } : {}),
    ...(isGone ? { isGone } : {}),
    ...(isFrequent ? { isFrequent } : {}),
    ...(isQuiet ? { isQuiet } : {}),
    ...(answer ? { answer } : {}),
    ...(hasTrouble ? { hasTrouble } : {}),
    ...(hasPerson ? { hasPerson } : {}),
  };
}

/** The rows of chats at rest. There is nothing in them but the summary, the person's marks and the name of where a meeting began. */
const restingRows = new WeakMap<
  ConversationSummary,
  {
    person: string; mark: PersonMarks['marks'][string] | undefined; since: number; from: string | undefined;
    agentName: string | undefined; run: RunOf | undefined; row: ConversationListItem;
  }
>();

/** Makes rows out of chats. Everything it needs is there already, so a row and the version read beside it fit together. */
export function rowMaker(chats: Chats, loaded: PersonMarks): (id: string) => ConversationListItem {
  const marks = newestMarks(loaded);
  const me = signedInPerson(marks);
  const questions = openQuestions();
  const notes = waitingNotesByChat();
  const suggested = (id: string): ChatWait | undefined => {
    const [note] = notes.get(id) ?? [];
    return note && { waitingFor: 'note', waitingSince: suggestedAt(note), waitingText: lineOf(note.content) };
  };
  const beganIn = ({ meetingFrom: from }: ConversationSummary) =>
    from && ('chat' in from ? chats.get(from.chat)?.title : from.machine);
  const isVersion = (id: string) => chats.versionsOf(id).length > 1;
  const versionsIn = (id: string): ChatVersion[] => chats.versionsOf(id).map(version => {
    const { chat, replaces, message, again } = chats.get(version)!.versionOf ?? {};
    return {
      chat: version,
      ...(chat && replaces && message ? { corrected: { message, replaces: { message: replaces, ...(chats.get(chat) ? { chat } : {}) }, ...(again ? { again } : {}) } } : {}),
    };
  });
  const branchedFrom = ({ branchOf }: ConversationSummary) => {
    if (!branchOf) return undefined;
    const source = chats.get(branchOf.chat);
    return source ? { chat: branchOf.chat, title: source.title } : { title: branchOf.title };
  };
  const runOf = (id: string): RunOf | undefined => {
    const summary = chats.get(id)!;
    if (!isRunOfAutomation(summary)) return undefined;
    const automation = summary.plannedExecutionId!;
    const { newest = id, atWork = [] } = chats.runsOf(automation) ?? {};
    return {
      automation: listedAutomation(automation), newest, isGone: isAutomationGone(automation),
      atWork: newest === id ? [...atWork].findLast(run => run !== id) : undefined,
      isPinned: Boolean((newest === id && marks.marks[markOfAutomation(automation)]?.pinned) || markOf(marks, id)?.pinned),
    };
  };
  const now = (id: string) => {
    const chat = conversationNow(chats.get(id)!);
    const waiting = questions.get(id)
      ?? (chat.waitingFor && pick(chat, 'waitingFor', 'waitingSince', 'waitingText', 'waitingAbout'))
      ?? (chat.status === 'running' ? undefined : suggested(id));
    return { chat, waiting };
  };
  const rowOf = (id: string): ConversationListItem => {
    const { chat, waiting } = now(id);
    const helpers = helpersBelow(chats, [id]).map(now);
    const asking = helpers.flatMap(helper => helper.waiting ? [helper.waiting] : [])
      .sort((left, right) => (left.waitingSince ?? 0) - (right.waitingSince ?? 0));
    const itsEnd = chat.status === 'error' && waiting?.waitingFor === 'decision' ? waiting : undefined;
    const asked = minBy(compact([waiting, ...asking]), wait => wait.waitingFor === 'note' ? 2 : Number(wait === itsEnd));
    const stopped = isStoppedConversation({ ...chat, isCancelled: getConversationStates().get(id)?.isCancelled });
    const underWay = chat.status === 'running' || chat.status === 'awaiting_tool_approval' || chat.status === 'paused_debug';
    const parent = chat.parentConversationId && chats.get(chat.parentConversationId) ? chat.parentConversationId : undefined;
    const atWork = [now(id), ...helpers].find(one => !one.waiting && one.chat.status === 'running');
    const activity = atWork && conversationActivity(atWork.chat.id);
    const mark = markOf(marks, id);
    const run = chatRunOf(id);
    const from = beganIn(chat);
    const root = rootOf(chats, id);
    const branchOf = branchedFrom(chat);
    const team = teamOfChat(id);
    const automation = runOf(id);
    const agentName = currentAgentNameOf(chat);
    return {
      id,
      title: chat.title,
      flowId: chat.flowId,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      lastUserMessageAt: chat.lastUserMessageAt,
      ...(chat.status ? { status: stopped ? 'completed' : chat.status } : {}),
      ...(run ? { run: run.id } : {}),
      ...(run?.automation ? { waitsForAutomation: run.automation } : {}),
      ...(run?.waitsFor === 'machine' && run.app ? { waitsForMachine: run.app } : {}),
      ...(run?.retryAt ? { retryAt: run.retryAt } : {}),
      ...(chat.recovery ? {
        recovery: underWay || !['running', 'paused'].includes(chat.recovery.classification)
          ? chat.recovery : { ...chat.recovery, classification: chat.lastError ? 'retryable_failure' as const : 'interrupted' as const },
      } : {}),
      source: shownSource(chat.source),
      plannedExecutionId: chat.plannedExecutionId,
      ...(automation ? { automation: runInList(id, chat, automation, asked?.waitingSince) } : {}),
      ...(root === id ? {} : parent ? { parentConversationId: parent, rootConversationId: root } : { shownAs: root }),
      ...(isVersion(id) ? { versions: versionsIn(id) } : {}),
      ...(branchOf ? { branchOf } : {}),
      ...(chat.author && me ? { author: { name: chat.author.name, ...(chat.author.id === me ? { isMe: true as const } : {}) } } : {}),
      ...(chat.sessionKey ? { sessionKey: chat.sessionKey } : {}),
      ...(chat.isMemoryUpkeep ? { isMemoryUpkeep: true } : {}),
      ...(chat.isTry ? { isTry: true } : {}),
      ...asked,
      ...(chat.resumesAt !== undefined ? { resumesAt: chat.resumesAt } : {}),
      ...(activity ? { activity } : {}),
      ...(chat.finishedAt ? { finishedAt: chat.finishedAt } : {}),
      ...(chat.lastError ? { lastError: chat.lastError } : {}),
      ...(helpers.length ? {
        helpers: {
          total: helpers.length,
          working: helpers.filter(helper => !helper.waiting && helper.chat.status === 'running').length,
          waiting: asking.length,
          ...(chat.source === 'meeting' ? { takePart: helpers.filter(helper => helper.chat.parentConversationId === id).length } : {}),
        },
      } : {}),
      ...(team ? { team } : {}),
      ...(chat.folder ? { folder: chat.folder } : {}),
      ...(chat.ai ? { ai: chat.ai } : {}),
      ...(agentName ? { agentName } : {}),
      ...(chat.personaId || chat.personaArchived ? { withMemory: true } : {}),
      ...(chat.machine ? { machine: chat.machine } : {}),
      ...(from ? { from } : {}),
      ...(chat.broughtIn ? { broughtIn: chat.broughtIn } : {}),
      ...(mark?.pinned || automation?.isPinned ? { pinned: true } : {}),
      ...(mark?.archivedAt !== undefined ? { archivedAt: mark.archivedAt } : {}),
      seenAt: mark?.seenAt ?? marks.since,
    };
  };
  const isAtRest = (id: string, { status, parentConversationId, branchOf }: ConversationSummary) => !parentConversationId && status !== 'running'
    && !branchOf && !isVersion(id)
    && !questions.has(id) && !notes.has(id) && !chatRunOf(id) && !getConversationStates().has(id) && !teamOfChat(id) && helpersBelow(chats, [id]).length === 0;
  return id => {
    const summary = chats.get(id)!;
    if (!isAtRest(id, summary)) return rowOf(id);
    const mark = markOf(marks, id);
    const from = beganIn(summary);
    const agentName = currentAgentNameOf(summary);
    const run = runOf(id);
    let known = restingRows.get(summary);
    if (!known || known.person !== marks.person || known.mark !== mark || known.since !== marks.since
      || known.from !== from || known.agentName !== agentName || !isEqual(known.run, run)) {
      known = { person: marks.person, mark, since: marks.since, from, agentName, run, row: rowOf(id) };
      restingRows.set(summary, known);
    }
    return known.row;
  };
}

/** The row of a chat in the trash. */
export async function deletedRowMaker(personas: boolean): Promise<{ chats: Chats; rowOf(id: string): ConversationListItem }> {
  const [{ chats, deleted }, marks, people] = await Promise.all([openDeletedChats(personas), loadConversationMarks(), peopleOfChats()]);
  const rowOf = rowMaker(chats, marks);
  return {
    chats,
    rowOf(id) {
      const { summary, deletedAt, deletedBy } = deleted.get(id)!;
      const name = people.nameOf(deletedBy);
      return {
        ...rowOf(id), deletedAt, keptUntil: deletedAt + TRASH_RETENTION_MS,
        ...(name ? { deletedBy: name } : {}),
        ...(people.mayDeleteForGood(summary) ? {} : { onlyOwnersDelete: true }),
      };
    },
  };
}

/** All chats of a list in their order, and the version they were read at. `eachHelper`: also the chats of helpers, as chats like all others. */
export async function chatsInList(
  query: ChatListQuery,
  personas: boolean,
  { eachHelper = false, whole = false, by = 'day' as GroupBy } = {},
): Promise<{
  rows: ConversationListItem[]; groups: Record<ChatGroup, ConversationListItem[]>; archivedThatWait: ConversationListItem[]; version: number; isReading: boolean; chats: Chats;
  /** So many chats there are without the search and the filters. */
  outOf: number;
}> {
  if (whole) await openWholeConversationIndex();
  const [live, marks] = await Promise.all([openChats(personas), loadConversationMarks()]);
  const { chats, rowOf } = query.view === 'deleted'
    ? await deletedRowMaker(personas)
    : { chats: live, rowOf: rowMaker(live, marks) };
  const { version, isReading } = live;
  const rows: ConversationListItem[] = [];
  const archivedThatWait: ConversationListItem[] = [];
  const everyChat = pick(query, 'view', 'runs');
  let outOf = 0;
  await inShortTurns(chats.ids(), id => {
    if (!chats.get(id) || (!eachHelper && rootOf(chats, id) !== id)) return;
    const row = rowOf(id);
    if (isInChatList(row, everyChat)) outOf += 1;
    if (isInChatList(eachHelper ? { ...row, parentConversationId: undefined } : row, query)) rows.push(row);
    else if (chatGroupOf(row) === 'needs-you' && isInChatList(row, { view: 'archived' })) archivedThatWait.push(row);
  });
  await shortTurn();
  const groups = groupChats(rows, row => chatGroupIn(by, row));
  return { rows: Object.values(groups).flat(), groups, archivedThatWait, version, isReading, chats, outOf };
}

export const isConversationId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);

export const areConversationIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(isConversationId);

export class ChatListQueryError extends Error {}

/** The place behind a row: what `compareChats` needs of it, so that the next page goes on there also when the row moved. */
function cursorBehind(row: ConversationListItem): string {
  return Buffer.from(JSON.stringify([row.id, chatTimeOf(row), chatGroupOf(row) === 'pinned' ? 1 : 0])).toString('base64url');
}

function placeOf(cursor: string): ConversationListItem {
  try {
    const [id, time, pinned] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof id === 'string' && Number.isFinite(time)) {
      return { id, title: '', flowId: null, createdAt: 0, updatedAt: time, pinned: pinned === 1 };
    }
  } catch { /* refused below */ }
  throw new ChatListQueryError('This page of the list is not known. Read the list from the start.');
}

/** One page of a list: behind a place in it, or by its headings. */
export interface ChatListPage extends SectionsPage {
  cursor?: string;
  grouping?: Grouping;
}

/** All headings with their numbers, and the chats of the ones that are open. What needs the person and what works always comes whole. */
async function readBySections(query: ChatListQuery, { grouping, ...page }: ChatListPage & { grouping: Grouping }, personas: boolean): Promise<ChatListAnswer> {
  const { rows, groups, archivedThatWait, version, isReading, outOf } = await chatsInList(query, personas, { by: grouping.by });
  await shortTurn();
  return {
    groups: { needsYou: groups['needs-you'], working: groups.working, automations: groups.automations },
    ...readSections([...groups.pinned, ...groups.others], grouping, page),
    ...(archivedThatWait.length ? { archivedThatWait } : {}),
    total: rows.length,
    ...(Object.keys(omit(query, 'view', 'runs')).length ? { outOf } : {}),
    ...(isReading ? { isReading } : {}),
    version,
  };
}

export async function readChatList(query: ChatListQuery, { grouping, ...page }: ChatListPage, personas: boolean): Promise<ChatListAnswer> {
  if (grouping) return readBySections(query, { ...page, grouping }, personas);
  const place = page.cursor === undefined ? undefined : placeOf(page.cursor);
  const { rows, groups, archivedThatWait, version, isReading } = await chatsInList(query, personas);
  const others = [...groups.pinned, ...groups.others].filter(row => !place || compareChats(place, row) < 0);
  const shown = others.slice(0, page.limit);
  return {
    groups: place ? { needsYou: [], working: [], automations: [] }
      : { needsYou: groups['needs-you'], working: groups.working, automations: groups.automations },
    rows: shown,
    ...(place || !archivedThatWait.length ? {} : { archivedThatWait }),
    ...(shown.length < others.length ? { nextCursor: cursorBehind(shown[shown.length - 1]) } : {}),
    total: rows.length,
    ...(query.newsFrom === undefined ? {} : { news: countNews(rows), newsOf: newsMarksOf(rows) }),
    ...(isReading ? { isReading } : {}),
    version,
  };
}

/** Everything the chats can be filtered by, also of those in the archive and in the trash. */
export async function readChatFilterChoices(personas: boolean): Promise<ChatFilterChoices> {
  const [live, { chats: deleted }] = await Promise.all([openChats(personas), openDeletedChats(personas), openListedPersonas().catch(() => undefined)]);
  const found = { agent: new Map<string, string>(), ai: new Map<string, string>(), folder: new Map<string, string>(), machine: new Map<string, string>() };
  for (const chats of [live, deleted]) {
    for (const id of chats.ids()) {
      const summary = chats.get(id)!;
      const { ai, folder, machine, isMemoryUpkeep, isTry } = summary;
      if (rootOf(chats, id) !== id || isMemoryUpkeep || isTry) continue;
      const agentName = currentAgentNameOf(summary);
      if (agentName) found.agent.set(agentName, agentName);
      if (ai) found.ai.set(ai, ai);
      if (folder) found.folder.set(folder.path, folder.name);
      if (machine) found.machine.set(machine, machine);
    }
  }
  return mapValues(found, choices => [...choices].map(([value, name]) => ({ value, name })));
}

export async function readChatHelpers(id: string, personas: boolean): Promise<ChatHelper[]> {
  const [chats, marks] = await Promise.all([openChats(personas), loadConversationMarks()]);
  const rowOf = rowMaker(chats, marks);
  const seen = new Set([id]);
  const below = (parent: string): ChatHelper[] => [...chats.helpersOf(parent)]
    .filter(helper => chats.get(helper) && !seen.has(helper) && seen.add(helper))
    .map(helper => ({ ...rowOf(helper), children: below(helper) }))
    .sort((left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1));
  return below(id);
}

const CHOICES = {
  view: ['active', 'archived', 'all', 'deleted'],
  state: ['needs-you', 'working', 'paused', 'done', 'failed'],
  source: ['chat', 'api', 'schedule', 'subflow', 'meeting', 'me', 'others'],
  only: ['with-helpers'],
  runs: ['all'],
} as const;
const TEXTS = ['agent', 'triesOf', 'ai', 'folder', 'machine', 'automation', 'q'];
const TIMES = ['from', 'to', 'newsFrom', 'newsTo'];

/** One reading of a filter for the list and for deleting: what is not understood is refused, never left out. */
export function chatListQueryOf(input: unknown): ChatListQuery {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ChatListQueryError('The filter is not a list of settings.');
  for (const [key, value] of Object.entries(input)) {
    const choices: readonly unknown[] | undefined = Object.hasOwn(CHOICES, key) ? CHOICES[key as keyof typeof CHOICES] : undefined;
    const known = choices ? choices.includes(value)
      : TEXTS.includes(key) ? typeof value === 'string' && value !== ''
        : TIMES.includes(key) && typeof value === 'number' && Number.isFinite(value);
    if (!known) throw new ChatListQueryError(`The filter "${key}" is not known or its value does not fit.`);
  }
  return input as ChatListQuery;
}

/** A time zone this computer does not know is no reason to show no list. */
function calendarIn(zone: unknown): Calendar {
  const timeZone = isTimeZone(zone) ? zone : ownTimeZone();
  return { dayOf: moment => localDay(moment, timeZone), startOf: day => startOfDay(day, timeZone) };
}

export function chatListQueryOfUrl(params: URLSearchParams): { query: ChatListQuery } & ChatListPage {
  const settings: Record<string, unknown> = {};
  for (const [key, value] of params) {
    if (key === 'workspace') continue;
    if (Object.hasOwn(settings, key)) throw new ChatListQueryError(`"${key}" is given twice.`);
    settings[key] = value !== '' && (key === 'limit' || TIMES.includes(key)) ? Number(value) : value;
  }
  const { limit = 100, cursor, ...others } = settings;
  const bySections = sectionsAskedFor(pick(others, SECTION_SETTINGS), calendarIn, key => { throw new ChatListQueryError(`"${key}" does not fit.`); });
  if (!Number.isSafeInteger(limit) || Number(limit) < (bySections.grouping ? 0 : 1)) throw new ChatListQueryError('The number of chats does not fit.');
  return { query: chatListQueryOf(omit(others, SECTION_SETTINGS)), limit: Number(limit), ...(typeof cursor === 'string' ? { cursor } : {}), ...bySections };
}
