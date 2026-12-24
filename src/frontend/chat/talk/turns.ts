import isEqual from 'lodash/isEqual';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, MessagePage, StepLine, TurnBegin } from '@/shared/types/chatPage';
import { SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { belongsToTalk, startsTurn, withFiles } from '@/shared/utils/talkTurns';
import { isFailedToolResult } from '@/shared/utils/toolResult';
import { HUMAN_STEP_REJECTED_RESULT } from '@/utils/shared/humanStep';
import { answeredOf } from './cards/answered';
import { checklistOf } from './checklist';
import { isSummary, mediaOf, savedFileOf, saysSomething, textOf } from './messageContent';
import type {
  ChecklistItem, SavedFile, StepGap, TalkGap, TalkHelper, TalkPart, TalkSlot, TalkStep, TalkTurn,
} from './types';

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
  gaps: Array<{ at: number; begin: TurnBegin; gap: TalkGap }>;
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

function stretchesOf(pages: readonly MessagePage[]): Stretch[] {
  const stretches: Stretch[] = [];
  const begin = (cut: Partial<Stretch>) =>
    stretches.push({ messages: [], hasBegin: true, hasEnd: true, gaps: [], ...cut });

  pages.forEach((page, index) => {
    const older = pages[index - 1];
    const last = stretches.at(-1);
    const isAfterGap = page.before !== undefined || older?.after !== undefined;
    if (last && isAfterGap && page.begin && page.begin.id === (last.begin ?? last.messages[0])?.id) {
      last.gaps.push({ at: last.messages.length, begin: page.begin, gap: readBetween(older, page) });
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

function readHelpers({ content }: FlujoChatMessage): TalkHelper[] {
  if (typeof content !== 'string') return [];
  try {
    const { lanes } = JSON.parse(content) as { lanes?: Array<Record<string, string | undefined>> };
    return (lanes ?? []).flatMap(({ conversationId, laneTitle, subflowName }) =>
      conversationId ? [{ chat: conversationId, name: laneTitle ?? subflowName }] : []);
  } catch {
    return [];
  }
}

type Call = NonNullable<Extract<FlujoChatMessage, { role: 'assistant' }>['tool_calls']>[number];

function toolOf({ mcpToolCalls }: FlujoChatMessage, call: Call) {
  const target = mcpToolCalls?.[call.id];
  return {
    toolName: target?.toolName ?? call.function.name, app: target?.serverName, arguments: call.function.arguments,
  };
}

function readChecklist(message: FlujoChatMessage): ChecklistItem[] {
  const tools = (message.role === 'assistant' && message.tool_calls || []).map(call => toolOf(message, call));
  return tools.map(tool => stepLineOf(tool).key === 'chat.step.todo' ? checklistOf(tool.arguments) : [])
    .findLast(items => items.length > 0) ?? [];
}

/** The same message is asked again each time the talk grows: it is read once. */
function readOnce<Rest extends unknown[], Found>(read: (message: FlujoChatMessage, ...rest: Rest) => Found) {
  const known = new WeakMap<FlujoChatMessage, { found: Found }>();
  return (message: FlujoChatMessage, ...rest: Rest): Found => {
    const entry = known.get(message) ?? { found: read(message, ...rest) };
    known.set(message, entry);
    return entry.found;
  };
}

const helpersIn = readOnce(readHelpers);
const checklistIn = readOnce(readChecklist);
const answeredIn = readOnce((_result, step: TalkStep) => answeredOf(step));

type StepBlock = { kind: 'steps'; id: string; steps: TalkStep[]; gaps?: StepGap[] };
type WorkPart = Exclude<TalkPart, { kind: 'steps' }> | StepBlock;

/** Collects what happened in one turn, in the order it happened. `done` steps stand before the first message. */
function createWork(isLive: boolean, done: number) {
  const parts: WorkPart[] = [];
  const steps = new Map<string, TalkStep>();
  const withoutResult = new Map<string, TalkStep[]>();
  const withHelpers: TalkStep[] = [];
  const saved = new Map<string, SavedFile>();
  let checklist: ChecklistItem[] = [];
  let decided = 0;
  const unfinished: TalkStep['state'] = isLive ? 'working' : 'stopped';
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
      addSlot({ kind: 'workflow', id: `workflow:${added.id}`, step: added });
    }
    return added;
  };

  /** What the person decided is one line, not a step and a card. */
  const replaceWithCard = (step: TalkStep, slot: TalkSlot) => {
    const block = parts.find((part): part is StepBlock => part.kind === 'steps' && part.steps.includes(step))!;
    const at = block.steps.indexOf(step);
    block.steps.splice(at, 1);
    block.gaps = block.gaps?.map(gap => gap.at > at ? { ...gap, at: gap.at - 1 } : gap);
    if (!block.steps.length && !block.gaps) parts.splice(parts.indexOf(block), 1);
    decided += 1;
    addSlot(slot);
  };

  const addAnswer = (message: FlujoChatMessage) => {
    const { id, timestamp, subflowResult } = message;
    if (subflowResult) {
      const { conversationId, laneTitle, subflowName, status } = subflowResult;
      const name = laneTitle ?? subflowName;
      addStep({
        id: `helper:${id}`,
        messageId: id,
        toolName: 'subflow',
        startedAt: timestamp,
        endedAt: timestamp,
        state: status === 'error' ? 'failed' : 'done',
        helpers: conversationId ? [{ chat: conversationId, name }] : [],
      });
    }
    if (isSummary(message)) addSlot({ kind: 'summary', id, message });
    else if (saysSomething(message)) parts.push({ kind: 'text', id, message });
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
    const isDenied = textOf(message) === HUMAN_STEP_REJECTED_RESULT;
    step.state = isDenied ? 'stopped' : isFailedToolResult(message) ? 'failed' : 'done';
    if (isHelperCall(step)) step.helpers = helpersIn(message);
    const answered = answeredIn(message, step);
    if (answered) replaceWithCard(step, { kind: 'answered', id: `answered:${step.id}`, step, answered });
    const file = step.toolName.endsWith('write_resource') && savedFileOf(message);
    if (file) saved.set(file.name, file);
    const teamId = step.toolName.endsWith('team_start') && /"teamId"\s*:\s*"([^"]+)"/.exec(textOf(message))?.[1];
    if (teamId) addSlot({ kind: 'team', id: `team:${teamId}`, teamId });
    if (message.ui) {
      addSlot({ kind: 'app', id: `app:${message.ui.serverName}:${message.ui.uri}`, message, step });
    }
  };

  /** What the server said while it happened. That something failed is said here first and may be lost in the result. */
  const addFact = ({ helperChat, helperName, ...fact }: StepLine, isMessageLoaded: () => boolean) => {
    const known = steps.get(fact.id)
      ?? (helperChat && withHelpers.find(step => step.helpers.some(({ chat }) => chat === helperChat)));
    if (known) {
      known.startedAt = Math.min(known.startedAt, fact.startedAt);
      if (!known.result || fact.state === 'failed') Object.assign(known, { state: fact.state, endedAt: fact.endedAt });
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

  const addGap = (begin: TurnBegin, gap: TalkGap) => {
    passMissing();
    const block = blockAtEnd(`after ${gap.fromAbove!.messageId}`);
    block.gaps = [...(block.gaps ?? []), { ...gap, at: block.steps.length, steps: Math.max(0, begin.steps - count) }];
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

  return { parts, addSlot, addAnswer, addResult, addFact, addGap, passMissing, finish, stepCount: () => count - decided };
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
  key: string, { messages, begin, gaps, hasEnd }: Stretch, run: ChatRun | undefined, isOfEarlierTurn: (step: string) => boolean,
) {
  const work = createWork(run !== undefined, begin?.steps ?? 0);
  const addGapsAt = (index: number) =>
    gaps.filter(({ at }) => at === index).forEach(gap => work.addGap(gap.begin, gap.gap));
  messages.forEach((message, index) => {
    addGapsAt(index);
    if (message.setupChange) work.addSlot({ kind: 'setup', id: message.id, change: message.setupChange });
    else if (message.role === 'assistant') work.addAnswer(message);
    else if (message.role === 'tool') work.addResult(message);
    else if (index > 0 || !startsTurn(message)) work.parts.push({ kind: 'note', id: message.id, message });
  });
  addGapsAt(messages.length);
  if (!hasEnd) work.passMissing();
  const allLoadedSince = messages[gaps.at(-1)?.at ?? 0]?.timestamp ?? Infinity;
  for (const step of run?.steps ?? []) {
    if (step.startedAt < messages[0].timestamp) continue;
    work.addFact(step, () => step.startedAt >= allLoadedSince && !isOfEarlierTurn(step.id));
  }
  const files = [begin, ...gaps.map(gap => gap.begin)].map(done => done?.files)
    .concat(messages.map(message => message.changedFiles))
    .reduce<TurnBegin['files']>(withFiles, []);
  if (hasEnd) work.finish(key, files);
  return { parts: work.parts, stepCount: work.stepCount(), files };
}

const stretches = new WeakMap<TalkTurn, Stretch>();

function isSameStretch({ messages, ...stretch }: Stretch, { messages: others, ...other }: Stretch): boolean {
  return messages.length === others.length && messages.every((message, at) => message === others[at])
    && isEqual(stretch, other);
}

/**
 * Makes turns of the loaded messages. `run` is the work going on: it belongs to the last turn. A turn that did not
 * change is the same object as in `previous`, so nothing that shows it is painted again.
 */
export function turnsOf(
  pages: readonly MessagePage[],
  run: ChatRun | undefined,
  previous: readonly TalkTurn[],
): TalkTurn[] {
  const turnOfMessage = new Map(previous.flatMap(turn => turn.messages.map(message => [message.id, turn] as const)));
  const taken = new Set<string>();
  const loaded = stretchesOf(pages);
  return loaded.map((stretch, index) => {
    const { messages, begin, hasBegin, hasEnd, gapBefore, gapAfter } = stretch;
    const live = run !== undefined && index === loaded.length - 1 && hasEnd;
    const before = messages.map(message => turnOfMessage.get(message.id)).find(turn => turn && !taken.has(turn.key));
    const key = before?.key ?? [begin, ...messages].find(message => message && !taken.has(message.id))!.id;
    taken.add(key);
    if (before && !live && !before.live && isSameStretch(stretch, stretches.get(before)!)) return before;
    const isOfEarlierTurn = (step: string) => loaded.slice(0, index).some(earlier =>
      earlier.messages.some(message => message.role === 'assistant' && message.tool_calls?.some(({ id }) => id === step)));
    const { parts, stepCount, files } = workOf(key, stretch, live ? run : undefined, isOfEarlierTurn);
    const turn: TalkTurn = {
      key, messages, hasBegin, hasEnd, live, stepCount, files,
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
  return key === 'chat.step.todo' || key === 'chat.step.wentOn';
}

/** What the agent said to the person once the work was done. Without such words the last ones it wrote. */
export function answersOf(parts: readonly TalkPart[]): ReadonlySet<string> {
  const lastWork = parts.findLastIndex(part => part.kind === 'steps' && (part.gaps || !part.steps.every(isBookkeeping)));
  const texts = parts.filter(part => part.kind === 'text');
  const after = parts.slice(lastWork + 1).filter(part => part.kind === 'text');
  return new Set((after.length ? after : texts.slice(-1)).map(part => part.id));
}

/** Pictures, sound, files, cards and what another AI said stay to be seen when the work is folded into one line. */
export function canFold(part: TalkPart): boolean {
  if (part.kind === 'note') return !part.message.agentMessage;
  return part.kind === 'steps' || (part.kind === 'text' && mediaOf(part.message).length === 0);
}

export function stepsOf(turn: TalkTurn): TalkStep[] {
  return turn.parts.flatMap(part => part.kind === 'steps' ? part.steps : []);
}

/** A block with missing messages opens all of the turn: when they are loaded they can be more than one block. */
export function idsToOpen(turn: TalkTurn, block: TalkPart & { kind: 'steps' }): string[] {
  return block.gaps ? [turn.key, block.id] : [block.id, turn.key];
}

/** What to open to see this message, when it is inside folded work: its block while the agent works, else all of it. */
export function blockOfMessage(turns: readonly TalkTurn[], messageId: string): string | undefined {
  const turn = turns.find(({ messages }) => messages.some(message => message.id === messageId));
  if (!turn?.live) return turn?.key;
  for (const part of turn.parts) {
    if (part.kind === 'steps' && part.steps.some(step => step.messageId === messageId || step.result?.id === messageId)) {
      return idsToOpen(turn, part)[0];
    }
  }
  return undefined;
}
