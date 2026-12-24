import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, MessagePage, StepLine } from '@/shared/types/chatPage';
import { SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import { HUMAN_STEP_REJECTED_RESULT } from '@/utils/shared/humanStep';
import { answeredOf } from './cards/answered';
import { checklistOf } from './checklist';
import { isSummary, mediaOf, savedFileOf, saysSomething, textOf } from './messageContent';
import type { SavedFile, TalkHelper, TalkPart, TalkSlot, TalkStep, TalkTurn } from './types';

type Messages = readonly FlujoChatMessage[];

export function isFromPerson({ role, agentMessage, triggerEvent, goalTurn, flujoNotice }: FlujoChatMessage): boolean {
  return role === 'user' && !agentMessage && !triggerEvent && !goalTurn && !flujoNotice;
}

/** An agent, an automation or a goal starts a turn as well, unless it speaks into the work. */
function startsTurn(message: FlujoChatMessage): boolean {
  return isFromPerson(message) || (message.role === 'user' && !message.injected && !message.flujoNotice);
}

function belongsToTalk({ role, depth, setupChange }: FlujoChatMessage): boolean {
  return !depth && (role !== 'system' || setupChange !== undefined);
}

interface Stretch {
  messages: FlujoChatMessage[];
  hasBegin: boolean;
  hasEnd: boolean;
  afterGap: boolean;
}

function stretchesOf(pages: readonly MessagePage[]): Stretch[] {
  const stretches: Stretch[] = [];
  pages.forEach((page, index) => {
    const isGap = index > 0 && (page.before !== undefined || pages[index - 1].after !== undefined);
    if (index === 0 || isGap) {
      stretches.push({ messages: [], hasBegin: page.before === undefined && !isGap, hasEnd: true, afterGap: isGap });
    }
    for (const message of page.messages.filter(belongsToTalk)) {
      if (startsTurn(message)) {
        if (stretches.at(-1)!.messages.length) {
          stretches.push({ messages: [], hasBegin: true, hasEnd: true, afterGap: false });
        }
        stretches.at(-1)!.hasBegin = true;
      }
      stretches.at(-1)!.messages.push(message);
    }
    if (page.after !== undefined || pages[index + 1]?.before !== undefined) stretches.at(-1)!.hasEnd = false;
  });
  return stretches.filter(stretch => stretch.messages.length > 0);
}

function helpersIn(content: unknown): TalkHelper[] {
  if (typeof content !== 'string') return [];
  try {
    const { lanes } = JSON.parse(content) as { lanes?: Array<Record<string, string | undefined>> };
    return (lanes ?? []).flatMap(({ conversationId, laneTitle, subflowName }) =>
      conversationId ? [{ chat: conversationId, name: laneTitle ?? subflowName }] : []);
  } catch {
    return [];
  }
}

function saysError(message: FlujoChatMessage): boolean {
  if (message.ui?.isError) return true;
  if (typeof message.content !== 'string' || !/^\s*\{[^]*"(?:isError|error)"\s*:/.test(message.content)) return false;
  try {
    const { isError, error } = JSON.parse(message.content) as { isError?: unknown; error?: unknown };
    return isError === true || (error !== undefined && error !== null);
  } catch {
    return false;
  }
}

/** Collects what happened in one turn, in the order it happened. */
function createWork(isLive: boolean) {
  const parts: TalkPart[] = [];
  const steps: TalkStep[] = [];
  const saved = new Map<string, SavedFile>();
  const unfinished: TalkStep['state'] = isLive ? 'working' : 'stopped';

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
    const twins = steps.filter(({ id }) => id === step.id || id.startsWith(`${step.id}#`)).length;
    const added = twins ? { ...step, id: `${step.id}#${twins}` } : step;
    steps.push(added);
    const last = parts.at(-1);
    if (last?.kind === 'steps') last.steps = [...last.steps, added];
    else parts.push({ kind: 'steps', id: `steps:${added.id}`, steps: [added] });
    if (added.toolName.endsWith('run_workflow')) {
      addSlot({ kind: 'workflow', id: `workflow:${added.id}`, step: added });
    }
  };

  /** What the person decided is one line, not a step and a card. */
  const replaceWithCard = (step: TalkStep, slot: TalkSlot) => {
    const block = parts.find(part => part.kind === 'steps' && part.steps.includes(step));
    if (block?.kind === 'steps') block.steps = block.steps.filter(other => other !== step);
    if (block?.kind === 'steps' && !block.steps.length) parts.splice(parts.indexOf(block), 1);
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
    for (const call of message.tool_calls ?? []) {
      const target = message.mcpToolCalls?.[call.id];
      addStep({
        id: call.id,
        messageId: id,
        toolName: target?.toolName ?? call.function.name,
        app: target?.serverName,
        arguments: call.function.arguments,
        startedAt: timestamp,
        state: unfinished,
        helpers: [],
      });
    }
  };

  const addResult = (message: FlujoChatMessage & { role: 'tool' }) => {
    const called = message.tool_call_id;
    const step = steps.find(({ id, result }) => !result && (id === called || id.startsWith(`${called}#`)));
    if (!step) return;
    step.result = message;
    step.endedAt = message.timestamp;
    const isDenied = textOf(message) === HUMAN_STEP_REJECTED_RESULT;
    step.state = isDenied ? 'stopped' : saysError(message) ? 'failed' : 'done';
    if (isHelperCall(step)) step.helpers = helpersIn(message.content);
    const answered = answeredOf(step);
    if (answered) replaceWithCard(step, { kind: 'answered', id: `answered:${step.id}`, step, answered });
    const file = step.toolName.endsWith('write_resource') && savedFileOf(message);
    if (file) saved.set(file.name, file);
    const teamId = step.toolName.endsWith('team_start') && /"teamId"\s*:\s*"([^"]+)"/.exec(textOf(message))?.[1];
    if (teamId) addSlot({ kind: 'team', id: `team:${teamId}`, teamId });
    if (message.ui) {
      addSlot({ kind: 'app', id: `app:${message.ui.serverName}:${message.ui.uri}`, message, step });
    }
  };

  const addFact = ({ helperChat, helperName, ...fact }: StepLine) => {
    const known = steps.find(step => step.id === fact.id
      || (helperChat !== undefined && step.helpers.some(({ chat }) => chat === helperChat)));
    if (known) {
      known.startedAt = Math.min(known.startedAt, fact.startedAt);
      if (!known.result) Object.assign(known, { state: fact.state, endedAt: fact.endedAt });
      return;
    }
    const helpers = helperChat ? [{ chat: helperChat, name: helperName }] : [];
    const caller = helperChat && steps.find(step => isHelperCall(step)
      && step.startedAt <= fact.startedAt && (step.endedAt ?? Infinity) >= fact.startedAt);
    if (caller) caller.helpers = [...caller.helpers, ...helpers];
    else addStep({ ...fact, helpers });
  };

  /** The to-do list as the agent wrote it last. Nothing in it is in progress once the work is over. */
  const addChecklist = (id: string) => {
    const items = steps.map(step => stepLineOf(step).key === 'chat.step.todo' ? checklistOf(step.arguments) : [])
      .findLast(list => list.length > 0);
    if (!items) return;
    addAtEnd({
      kind: 'checklist', id,
      items: isLive ? items : items.map(item => item.state === 'now' ? { ...item, state: 'open' } : item),
    });
  };

  return { parts, saved, addSlot, addAtEnd, addAnswer, addResult, addFact, addChecklist };
}

function isHelperCall({ toolName }: TalkStep): boolean {
  return toolName.startsWith(SUBFLOW_TOOL_PREFIX);
}

/** A block of steps keeps its id when older steps of it are loaded. */
function keepIds(parts: TalkPart[], before: TalkTurn | undefined): TalkPart[] {
  const known = new Map(before?.parts.flatMap(part =>
    part.kind === 'steps' ? part.steps.map(step => [step.id, part.id] as const) : []));
  const taken = new Set<string>();
  for (const part of parts) {
    if (part.kind !== 'steps') continue;
    part.id = part.steps.map(step => known.get(step.id)).find(id => id && !taken.has(id)) ?? part.id;
    taken.add(part.id);
  }
  return parts;
}

function partsOf(messages: Messages, hasEnd: boolean, run: ChatRun | undefined, knownSteps: ReadonlySet<string>) {
  const work = createWork(run !== undefined);
  for (const message of messages) {
    if (message.setupChange) work.addSlot({ kind: 'setup', id: message.id, change: message.setupChange });
    else if (message.role === 'assistant') work.addAnswer(message);
    else if (message.role === 'tool') work.addResult(message);
    else if (message !== messages[0] || !startsTurn(message)) {
      work.parts.push({ kind: 'note', id: message.id, message });
    }
  }
  for (const step of run?.steps ?? []) {
    if (!knownSteps.has(step.id) && step.startedAt >= messages[0].timestamp) work.addFact(step);
  }
  work.addChecklist(`checklist:${messages[0].id}`);
  const files = new Map(messages.flatMap(message => message.changedFiles ?? []).map(file => [file.path, file]));
  if ((files.size || work.saved.size) && hasEnd && !run) {
    work.addAtEnd({
      kind: 'files', id: `files:${messages[0].id}`, files: [...files.values()], saved: [...work.saved.values()],
    });
  }
  return work.parts;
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
  const stretches = stretchesOf(pages);
  return stretches.map(({ messages, hasBegin, hasEnd, afterGap }, index) => {
    const live = run !== undefined && index === stretches.length - 1 && hasEnd;
    const before = messages.map(message => turnOfMessage.get(message.id)).find(turn => turn && !taken.has(turn.key));
    const key = before?.key ?? messages.find(message => !taken.has(message.id))!.id;
    taken.add(key);
    if (before && !live && !before.live && before.hasBegin === hasBegin && before.hasEnd === hasEnd
      && before.afterGap === afterGap && before.messages.length === messages.length
      && before.messages.every((message, at) => message === messages[at])) return before;
    const knownSteps = new Set(live ? stepsOfEarlierTurns(stretches.slice(0, index)) : []);
    return {
      key, messages, hasBegin, hasEnd, afterGap, live,
      ...(startsTurn(messages[0]) ? { request: messages[0] } : {}),
      parts: keepIds(partsOf(messages, hasEnd, live ? run : undefined, knownSteps), before),
      startedAt: messages[0].timestamp,
      endedAt: messages.at(-1)!.timestamp,
    };
  });
}

function stepsOfEarlierTurns(stretches: readonly Stretch[]): string[] {
  return stretches.flatMap(({ messages }) =>
    messages.flatMap(message => message.role === 'assistant' ? (message.tool_calls ?? []).map(call => call.id) : []));
}

/** Steps that only keep order: an answer written before them is still the answer. */
function isBookkeeping(step: TalkStep): boolean {
  const { key } = stepLineOf(step);
  return key === 'chat.step.todo' || key === 'chat.step.wentOn';
}

/** What the agent said to the person once the work was done. Without such words the last ones it wrote. */
export function answersOf(parts: readonly TalkPart[]): ReadonlySet<string> {
  const lastWork = parts.findLastIndex(part => part.kind === 'steps' && !part.steps.every(isBookkeeping));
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
