import isEqual from 'lodash/isEqual';
import { waitsForItsTurn } from '@/shared/chatRun';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, Matter, MessagePage, StepLine, TurnBegin, WriterOfTurn } from '@/shared/types/chatPage';
import { isHandoffToolName, SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { belongsToTalk, startsTurn, stepsIn, tokensIn, withFiles } from '@/shared/utils/talkTurns';
import { isStoppedCallText } from '@/shared/utils/stoppedCall';
import { isFailedToolResult } from '@/shared/utils/toolResult';
import { refusalIn } from '@/shared/utils/refusalText';
import { isSummary, mediaOf, savedFileOf, saysSomething, textOf } from './messageContent';
import { nameOfWriter } from './speaker';
import { groupSteps, idToOpen } from './stepGroups';
import { answeredIn, checklistIn, helpersIn, keptNoteIn, stepIn, toolOf } from './toolMessages';
import type {
  ChecklistItem, SavedFile, StepGap, TalkGap, TalkPart, TalkSlot, TalkStep, TalkTurn,
} from './types';

/** FLUJO's app for files once showed changes in a window of its own. Older chats still name it, and show the changed files themselves. */
const OLD_WINDOW_OF_CHANGES = 'ui://devcanvas/diff';

/** The loaded messages of one turn. */
interface Stretch {
  messages: FlujoChatMessage[];
  /** What was done before the first of them, when the turn began earlier. */
  begin?: TurnBegin;
  hasBegin: boolean;
  hasEnd: boolean;
  gapBefore?: TalkGap;
  gapAfter?: TalkGap;
  /** Where messages are missing between them, by the index of the next one. */
  gaps: Array<{ at: number; begin: TurnBegin; gap: TalkGap; beside: StepGap['beside'] }>;
  /** What the person is asked now. */
  asked?: Array<Pick<Matter, 'id' | 'kind'>>;
}

function readsOnFrom(page: MessagePage): TalkGap['fromAbove'] {
  if (page.end !== undefined) return { side: 'around', messageId: page.end };
  return { side: 'after', messageId: page.after ?? page.messages.at(-1)!.id };
}

function readsBackFrom(page: MessagePage): TalkGap['fromBelow'] {
  if (page.begin) return { side: 'around', messageId: page.begin.id };
  return { side: 'before', messageId: page.before ?? page.messages[0].id };
}

/** Inside a turn the messages are read one page after the other, from the side the person is at. */
function readBetween(older: MessagePage, newer: MessagePage): TalkGap {
  return {
    fromAbove: { side: 'after', messageId: older.after ?? older.messages.at(-1)!.id },
    fromBelow: { side: 'before', messageId: newer.before ?? newer.messages[0].id },
  };
}

const isSilent = (message: FlujoChatMessage) => message.role === 'assistant' && !stepsIn(message) && !saysSomething(message);

/** The messages of a page that say or do something. The result of a tool belongs to the message that called it. */
const activeIn = ({ messages }: MessagePage) =>
  messages.filter(message => message.role !== 'tool' && belongsToTalk(message) && !isSilent(message)).map(({ id }) => id);

function stretchesOf(pages: readonly MessagePage[]): Stretch[] {
  const stretches: Stretch[] = [];
  const begin = (cut: Partial<Stretch>) =>
    stretches.push({ messages: [], hasBegin: true, hasEnd: true, gaps: [], ...cut });

  pages.forEach((page, index) => {
    const older = pages[index - 1];
    const last = stretches.at(-1);
    const isAfterGap = page.before !== undefined || older?.after !== undefined;
    if (last && isAfterGap && page.begin && page.begin.id === (last.begin ?? last.messages[0])?.id) {
      last.gaps.push({ at: last.messages.length, begin: page.begin, gap: readBetween(older, page), beside: [older, page].map(activeIn) });
    } else if (!last || isAfterGap) {
      if (last) last.hasEnd = false;
      begin(isAfterGap ? {
        begin: page.begin,
        hasBegin: false,
        gapBefore: { fromBelow: readsBackFrom(page), ...(older ? { fromAbove: readsOnFrom(older) } : {}) },
      } : {});
    }
    for (const message of page.messages.filter(belongsToTalk)) {
      if (startsTurn(message)) {
        if (stretches.at(-1)!.messages.length) begin({});
        stretches.at(-1)!.hasBegin = true;
      }
      stretches.at(-1)!.messages.push(message);
    }
  });

  const newest = pages.at(-1);
  if (newest?.after !== undefined) {
    Object.assign(stretches.at(-1)!, { hasEnd: false, gapAfter: { fromAbove: readsOnFrom(newest) } });
  }
  return stretches.filter(stretch => stretch.messages.length > 0);
}

type StepBlock = { kind: 'steps'; id: string; steps: TalkStep[]; gaps?: StepGap[] };
type WorkPart = Exclude<TalkPart, { kind: 'steps' }> | StepBlock;

const workflowOf = ({ id }: TalkStep) => `workflow:${id}`;

/** Collects what happened in one turn, in the order it happened. `done` steps stand before the first message. */
function createWork(run: ChatRun | undefined, done: number) {
  const isLive = run !== undefined;
  const parts: WorkPart[] = [];
  const steps = new Map<string, TalkStep>();
  const withoutResult = new Map<string, TalkStep[]>();
  const withHelpers: TalkStep[] = [];
  const saved = new Map<string, SavedFile>();
  let checklist: ChecklistItem[] = [];
  let decided = 0;
  const unfinished: TalkStep['state'] = !isLive ? 'stopped' : run.waitsFor === 'test' ? 'paused' : 'working';
  let count = done;

  const blockAtEnd = (id: string): StepBlock => {
    const last = parts.at(-1);
    if (last?.kind === 'steps') return last;
    const block: StepBlock = { kind: 'steps', id: `steps:${id}`, steps: [] };
    parts.push(block);
    return block;
  };

  /** One card for one thing. It stays where it is and shows what is new: the view of an app does not begin again. */
  const addSlot = (slot: TalkSlot) => {
    const shown = parts.findIndex(part => part.id === slot.id);
    parts.splice(shown < 0 ? parts.length : shown, 1, { kind: 'slot', id: slot.id, slot });
  };

  /** Behind what was said and done, and before the line that says what is different from the next message on. */
  const addAtEnd = (slot: TalkSlot) => {
    const end = parts.findLastIndex(part => part.kind !== 'slot' || part.slot.kind !== 'setup') + 1;
    parts.splice(end, 0, { kind: 'slot', id: slot.id, slot });
  };

  const addStep = (step: TalkStep) => {
    let twins = 0;
    while (steps.has(twins ? `${step.id}#${twins}` : step.id)) twins += 1;
    const added = twins ? { ...step, id: `${step.id}#${twins}` } : step;
    steps.set(added.id, added);
    count += 1;
    if (isHelperCall(added) || added.helpers.length) withHelpers.push(added);
    blockAtEnd(added.id).steps.push(added);
    if (added.toolName.endsWith('run_workflow')) {
      addSlot({ kind: 'workflow', id: workflowOf(added), step: added });
    }
    return added;
  };

  /** One line for each machine that answered, at its last answer. */
  const addMachine = ({ id: messageId, fleetRun: run, timestamp }: FlujoChatMessage) => {
    if (!run) return;
    const id = `machine:${run.machineId}:${run.conversationId ?? messageId}`;
    const before = parts.findIndex(part => part.id === id);
    const [known] = before < 0 ? [] : parts.splice(before, 1);
    const since = known?.kind === 'slot' && known.slot.kind === 'machine' ? known.slot.since : timestamp;
    addSlot({ kind: 'machine', id, run, since });
  };

  const take = (step: TalkStep) => {
    const workflow = parts.findIndex(({ id }) => id === workflowOf(step));
    if (workflow >= 0) parts.splice(workflow, 1);
    const block = parts.find((part): part is StepBlock => part.kind === 'steps' && part.steps.includes(step))!;
    const at = block.steps.indexOf(step);
    block.steps.splice(at, 1);
    block.gaps = block.gaps?.map(gap => gap.at > at ? { ...gap, at: gap.at - 1 } : gap);
    if (!block.steps.length && !block.gaps) parts.splice(parts.indexOf(block), 1);
    decided += 1;
  };

  /** A tool that waits for a yes did nothing yet. Its card says what it wants to do. */
  const takeAsked = (asked: NonNullable<Stretch['asked']>) => {
    const isAsked = (step: TalkStep) => asked.some(({ id, kind }) => kind === 'approval'
      ? id.endsWith(`~${step.id}`)
      : (kind === 'question' || kind === 'task') && stepLineOf(step).key === 'chat.step.askedYou');
    for (const step of steps.values()) if (!step.result && step.endedAt === undefined && isAsked(step)) take(step);
  };

  /** The person has answered, and the agent only waits for its turn to read it. */
  const passAnswered = () => {
    for (const step of steps.values()) if (step.state === 'working' && stepLineOf(step).key === 'chat.step.askedYou') step.state = 'done';
  };

  const addAnswer = (message: FlujoChatMessage, by: string | undefined) => {
    const { id, timestamp, subflowResult } = message;
    if (subflowResult) {
      const { conversationId, laneTitle, subflowName, status, laneIndex, laneCount } = subflowResult;
      const name = laneTitle ?? subflowName;
      addStep({
        id: `helper:${id}`,
        messageId: id,
        toolName: 'subflow',
        startedAt: timestamp,
        endedAt: timestamp,
        state: status === 'error' ? 'failed' : 'done',
        helpers: conversationId ? [{ chat: conversationId, name, ...(laneCount > 1 ? { place: { at: laneIndex + 1, of: laneCount } } : {}) }] : [],
      });
    }
    if (isSummary(message)) addSlot({ kind: 'summary', id, message });
    else if (saysSomething(message)) parts.push({ kind: 'text', id, message, ...(by ? { by } : {}) });
    const list = checklistIn(message);
    if (list.length) checklist = list;
    for (const call of message.tool_calls ?? []) {
      const step = addStep({
        ...toolOf(message, call), id: call.id, messageId: id, startedAt: timestamp, state: unfinished, helpers: [],
      });
      withoutResult.set(call.id, [...(withoutResult.get(call.id) ?? []), step]);
    }
  };

  const addResult = (message: FlujoChatMessage & { role: 'tool' }) => {
    const step = withoutResult.get(message.tool_call_id)?.shift();
    if (!step) return;
    step.result = message;
    step.endedAt = message.timestamp;
    const text = textOf(message);
    step.state = refusalIn(text) || isStoppedCallText(text) ? 'stopped' : isFailedToolResult(message) ? 'failed' : 'done';
    if (isHandoffToolName(step.toolName)) {
      step.goesTo = stepIn(message);
      if (!step.goesTo && /^handoff_to_finish(?:_node)?$/.test(step.toolName)) { take(step); return; }
    }
    if (isHelperCall(step)) step.helpers = helpersIn(message);
    const answered = answeredIn(message, step);
    if (answered) {
      take(step);
      addSlot({ kind: 'answered', id: `answered:${step.id}`, step, answered });
    }
    const file = step.toolName.endsWith('write_resource') && savedFileOf(message);
    if (file) saved.set(file.name, file);
    const teamId = step.toolName.endsWith('team_start') && /"teamId"\s*:\s*"([^"]+)"/.exec(textOf(message))?.[1];
    if (teamId) addSlot({ kind: 'team', id: `team:${teamId}`, teamId });
    const note = step.toolName.endsWith('remember') && keptNoteIn(message);
    if (note) addSlot({ kind: 'kept-note', id: `kept-note:${note.id}`, note });
    if (message.ui && message.ui.uri !== OLD_WINDOW_OF_CHANGES) {
      addSlot({ kind: 'app', id: `app:${message.ui.serverName}:${message.ui.uri}`, message, step });
    }
  };

  /** What the server said while it happened. That something failed is said here first and may be lost in the result. */
  const addFact = ({ helperChat, helperName, ...said }: StepLine, isMessageLoaded: () => boolean) => {
    const fact = said.state === 'working' ? { ...said, state: unfinished } : said;
    const known = helperChat
      ? withHelpers.find(step => step.helpers.some(({ chat }) => chat === helperChat))
      : steps.get(fact.id);
    if (known) {
      known.startedAt = Math.min(known.startedAt, fact.startedAt);
      if (!known.result || fact.state === 'failed') Object.assign(known, { state: fact.state, endedAt: fact.endedAt, said: fact.said, output: fact.output });
      return;
    }
    if (!isMessageLoaded()) return;
    const helpers = helperChat ? [{ chat: helperChat, name: helperName }] : [];
    const caller = helperChat && withHelpers.find(step => isHelperCall(step)
      && step.startedAt <= fact.startedAt && (step.endedAt ?? Infinity) >= fact.startedAt);
    if (caller) caller.helpers = [...caller.helpers, ...helpers];
    else addStep({ ...fact, helpers });
  };

  /** Where messages are missing the results are missing too: the agent went on, so these steps are over. */
  const passMissing = () => withoutResult.forEach(waiting => waiting.forEach(step => { step.state = 'done'; }));

  const addGap = ({ begin, gap, beside }: Stretch['gaps'][number]) => {
    passMissing();
    const block = blockAtEnd(`after ${gap.fromAbove!.messageId}`);
    block.gaps = [...(block.gaps ?? []), { ...gap, at: block.steps.length, steps: Math.max(0, begin.steps - count), beside }];
    count = begin.steps;
    checklist = [];
  };

  /** What stands behind all of it when the end is there: the to-do list as the agent wrote it last, and the files. */
  const finish = (key: string, files: TurnBegin['files']) => {
    if (checklist.length) {
      const items = checklist.map(item => item.state === 'now' && !isLive ? { ...item, state: 'open' as const } : item);
      addAtEnd({ kind: 'checklist', id: `checklist:${key}`, items });
    }
    if ((files.length || saved.size) && !isLive) {
      addAtEnd({ kind: 'files', id: `files:${key}`, files, saved: [...saved.values()] });
    }
  };

  return { parts, addSlot, addAnswer, addMachine, addResult, addFact, addGap, passMissing, takeAsked, passAnswered, finish, stepCount: () => count - decided };
}

function isHelperCall({ toolName }: TalkStep): boolean {
  return toolName.startsWith(SUBFLOW_TOOL_PREFIX);
}

function isSameStep(one: TalkStep, other: TalkStep): boolean {
  const names = Object.keys(one) as Array<keyof TalkStep>;
  return names.length === Object.keys(other).length
    && names.every(name => one[name] === other[name] || (name === 'helpers' && isEqual(one.helpers, other.helpers)));
}

/** A step that did not change stays the same object, and a block keeps its id when older steps of it are loaded. */
function keepKnown(parts: WorkPart[], before: TalkTurn | undefined): TalkPart[] {
  const known = new Map(before?.parts.flatMap(part =>
    part.kind === 'steps' ? part.steps.map(step => [step.id, { step, block: part.id }] as const) : []));
  const taken = new Set<string>();
  for (const part of parts) {
    if (part.kind !== 'steps') continue;
    part.id = part.steps.map(step => known.get(step.id)?.block).find(id => id !== undefined && !taken.has(id)) ?? part.id;
    taken.add(part.id);
    part.steps = part.steps.map(step => {
      const same = known.get(step.id)?.step;
      return same && isSameStep(same, step) ? same : step;
    });
  }
  return parts;
}

function workOf(
  key: string, { messages, begin, gaps, hasEnd, asked = [] }: Stretch, run: ChatRun | undefined, isOfEarlierTurn: (step: string) => boolean,
) {
  const work = createWork(run, begin?.steps ?? 0);
  const addGapsAt = (index: number) =>
    gaps.filter(({ at }) => at === index).forEach(work.addGap);
  let by: WriterOfTurn | undefined = begin?.by;
  let standIn: FlujoChatMessage['standIn'];
  messages.forEach((message, index) => {
    const missing = gaps.find(({ at }) => at === index);
    by = message.answeredBy ?? (missing ? missing.begin.by : by);
    addGapsAt(index);
    if (message.standIn && !isEqual(message.standIn, standIn)) work.addSlot({ kind: 'stand-in', id: `${message.id}:stand-in`, standIn: message.standIn });
    if (message.role === 'assistant') standIn = message.standIn;
    if (message.setupChange) work.addSlot({ kind: 'setup', id: message.id, change: message.setupChange });
    else if (message.meetingEvent) work.addSlot({ kind: 'meeting', id: message.id, news: message.meetingEvent });
    else if (message.role === 'assistant') work.addAnswer(message, nameOfWriter(by, message));
    else if (message.role === 'tool') work.addResult(message);
    else if (index > 0 || !startsTurn(message)) work.parts.push({ kind: 'note', id: message.id, message });
    work.addMachine(message);
  });
  addGapsAt(messages.length);
  if (!hasEnd) work.passMissing();
  const allLoadedSince = messages[gaps.at(-1)?.at ?? 0]?.timestamp ?? Infinity;
  for (const step of run?.steps ?? []) {
    if (step.startedAt < messages[0].timestamp) continue;
    work.addFact(step, () => step.startedAt >= allLoadedSince && !isOfEarlierTurn(step.id));
  }
  work.takeAsked(asked);
  if (waitsForItsTurn(run)) work.passAnswered();
  const files = [begin, ...gaps.map(gap => gap.begin)].map(done => done?.files)
    .concat(messages.map(message => message.changedFiles))
    .reduce<TurnBegin['files']>(withFiles, []);
  if (hasEnd) {
    work.finish(key, files);
    const answerAgainFiles = messages.find(message => message.answerAgainFiles?.length)?.answerAgainFiles;
    if (answerAgainFiles && (!run || messages.some(message => message.role === 'assistant'))) {
      work.addSlot({ kind: 'answer-again-files', id: `answer-again-files:${key}`, files: answerAgainFiles });
    }
  }
  const since = gaps.at(-1);
  const usedBefore = since || begin ? (since?.begin ?? begin)?.tokens : 0;
  return {
    parts: work.parts, stepCount: work.stepCount(), files,
    ...(usedBefore === undefined ? {} : { tokens: usedBefore + tokensIn(...messages.slice(since?.at)) }),
  };
}

const stretches = new WeakMap<TalkTurn, Stretch>();

function isSameStretch({ messages, ...stretch }: Stretch, { messages: others, ...other }: Stretch): boolean {
  return messages.length === others.length && messages.every((message, at) => message === others[at])
    && isEqual(stretch, other);
}

/**
 * Makes turns of the loaded messages. `run` is the work going on: it belongs to the last turn. A turn that did not
 * change is the same object as in `previous`, so nothing that shows it is painted again. `matters` is what this chat
 * asks itself: a step of it can have the same id as one of a helper that asks.
 */
export function turnsOf(
  pages: readonly MessagePage[],
  run: ChatRun | undefined,
  previous: readonly TalkTurn[],
  matters: readonly Matter[] = [],
): TalkTurn[] {
  const turnOfMessage = new Map(previous.flatMap(turn => turn.messages.map(message => [message.id, turn] as const)));
  const taken = new Set<string>();
  const loaded = stretchesOf(pages);
  if (matters.length && loaded.length) loaded.at(-1)!.asked = matters.map(({ id, kind }) => ({ id, kind }));
  return loaded.map((stretch, index) => {
    const { messages, begin, hasBegin, hasEnd, gapBefore, gapAfter } = stretch;
    const live = run !== undefined && index === loaded.length - 1 && hasEnd;
    const before = messages.map(message => turnOfMessage.get(message.id)).find(turn => turn && !taken.has(turn.key));
    const key = before?.key ?? [begin, ...messages].find(message => message && !taken.has(message.id))!.id;
    taken.add(key);
    if (before && !live && !before.live && isSameStretch(stretch, stretches.get(before)!)) return before;
    const isOfEarlierTurn = (step: string) => loaded.slice(0, index).some(earlier =>
      earlier.messages.some(message => message.role === 'assistant' && message.tool_calls?.some(({ id }) => id === step)));
    const { parts, ...counted } = workOf(key, stretch, live ? run : undefined, isOfEarlierTurn);
    const turn: TalkTurn = {
      key, messages, hasBegin, hasEnd, live, ...counted,
      isCounted: hasEnd && (hasBegin || begin !== undefined),
      ...(gapBefore ? { gapBefore } : {}),
      ...(gapAfter ? { gapAfter } : {}),
      ...(startsTurn(messages[0]) ? { request: messages[0] } : {}),
      parts: keepKnown(parts, before),
      startedAt: begin?.at ?? messages[0].timestamp,
      endedAt: messages.at(-1)!.timestamp,
    };
    stretches.set(turn, stretch);
    return turn;
  });
}

/** Steps that only keep order: an answer written before them is still the answer. */
function isBookkeeping(step: TalkStep): boolean {
  const { key } = stepLineOf(step);
  return key === 'chat.step.todo' || key === 'chat.step.wentOn' || key === 'chat.step.wentOnNext';
}

/** What the agent said to the person once the work was done. Without such words the last ones it wrote. */
export function answersOf(parts: readonly TalkPart[]): ReadonlySet<string> {
  const lastWork = parts.findLastIndex(part => part.kind === 'steps' && (part.gaps || !part.steps.every(isBookkeeping)));
  const texts = parts.filter(part => part.kind === 'text');
  const after = parts.slice(lastWork + 1).filter(part => part.kind === 'text');
  return new Set((after.length ? after : texts.slice(-1)).map(part => part.id));
}

/** Pictures, sound, files, cards, what another AI said and apps it worked without stay to be seen when the work is folded into one line. */
export function canFold(part: TalkPart): boolean {
  if (part.kind === 'note') return !part.message.agentMessage && !part.message.missingApps;
  return part.kind === 'steps' || (part.kind === 'text' && mediaOf(part.message).length === 0);
}

export function stepsOf(turn: TalkTurn): TalkStep[] {
  return turn.parts.flatMap(part => part.kind === 'steps' ? part.steps : []);
}

/** A block with missing messages opens all of the turn: when they are loaded they can be more than one block. */
export function idsToOpen(turn: TalkTurn, block: TalkPart & { kind: 'steps' }): string[] {
  return block.gaps ? [turn.key, block.id] : [block.id, turn.key];
}

/**
 * What to open, one after the other, until this message is seen when it is inside folded work: the steps of its kind,
 * then its block while the agent works, else all of the turn.
 */
export function idsAround(turns: readonly TalkTurn[], messageId: string): string[] {
  const turn = turns.find(({ messages }) => messages.some(message => message.id === messageId));
  if (!turn) return [];
  for (const part of turn.parts) {
    if (part.kind !== 'steps') continue;
    const step = part.steps.find(one => one.messageId === messageId || one.result?.id === messageId);
    if (step) {
      const isInGroup = groupSteps(part.steps, part.gaps).some(({ steps }) => steps.length > 1 && steps.includes(step));
      return [
        ...(isInGroup ? [idToOpen('group', step)] : []),
        turn.live ? idsToOpen(turn, part)[0] : turn.key,
      ];
    }
  }
  return turn.live ? [] : [turn.key];
}
