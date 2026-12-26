import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage, TurnBegin, TurnPart } from '@/shared/types/chatPage';

export function isFromPerson({ role, agentMessage, triggerEvent, goalTurn, flujoNotice, meetingEvent }: FlujoChatMessage): boolean {
  return role === 'user' && !agentMessage && !triggerEvent && !goalTurn && !flujoNotice && !meetingEvent;
}

/** An agent, an automation or a goal starts a turn as well, unless it speaks into the work. */
export function startsTurn(message: FlujoChatMessage): boolean {
  return isFromPerson(message) || (message.role === 'user' && !message.injected && !message.flujoNotice);
}

/** What helpers and the system said does not stand in the talk, but a line about a changed setup does. */
export function belongsToTalk({ role, depth, setupChange }: FlujoChatMessage): boolean {
  return !depth && (role === 'user' || role === 'assistant' || role === 'tool' || setupChange !== undefined);
}

/** The steps this message adds to the work: the tools it calls, and the helper it is the answer of. */
export function stepsIn(message: FlujoChatMessage): number {
  if (message.role !== 'assistant') return 0;
  return (message.tool_calls?.length ?? 0) + (message.subflowResult ? 1 : 0);
}

/** How much of a talk these messages are, as a person sees it: work of any length ends in one answer. */
export interface SeenPart { own: number; others: number; answers: number; steps: number }

export function seenPartOf(messages: readonly FlujoChatMessage[]): SeenPart {
  const seen: SeenPart = { own: 0, others: 0, answers: 0, steps: 0 };
  let isAnswered = false;
  for (const message of messages.filter(belongsToTalk)) {
    if (startsTurn(message)) {
      seen[isFromPerson(message) ? 'own' : 'others'] += 1;
      isAnswered = false;
    }
    seen.steps += stepsIn(message);
    if (isAnswered || message.role !== 'assistant' || !message.content?.length) continue;
    seen.answers += 1;
    isAnswered = true;
  }
  return seen;
}

export function withFiles(files: TurnBegin['files'], changed: TurnBegin['files'] | undefined): TurnBegin['files'] {
  return changed?.length ? [...new Map([...files, ...changed].map(file => [file.path, file])).values()] : files;
}

export function turnBeginningWith({ id, timestamp }: FlujoChatMessage): TurnBegin {
  return { id, at: timestamp, steps: 0, files: [] };
}

/** The turn with this message in it: a new one when it starts one, else the one `soFar`. */
export function turnWith(soFar: TurnBegin | undefined, message: FlujoChatMessage): TurnBegin | undefined {
  if (!belongsToTalk(message)) return soFar;
  const turn = startsTurn(message) ? turnBeginningWith(message) : soFar;
  const steps = stepsIn(message);
  if (!turn || (!steps && !message.changedFiles?.length)) return turn;
  return { ...turn, steps: turn.steps + steps, files: withFiles(turn.files, message.changedFiles) };
}

export function turnPartOf(messages: readonly FlujoChatMessage[]): TurnPart {
  const talk = messages.filter(belongsToTalk);
  const firstStart = talk.findIndex(startsTurn);
  const last = (firstStart < 0 ? talk : talk.slice(0, firstStart)).at(-1)?.id;
  const { id, at, steps, files } = talk.slice(Math.max(0, talk.findLastIndex(startsTurn)))
    .reduce<TurnBegin>((turn, message) => turnWith(turn, message)!, { id: '', at: 0, steps: 0, files: [] });
  return { steps, files, ...(firstStart < 0 ? {} : { begin: { id, at } }), ...(last === undefined ? {} : { last }) };
}

/**
 * What a page has to say about the turns it cuts. It holds the messages from `from` up to and without `to` of a talk
 * with `total` messages.
 */
export function turnsCutBy(
  messageAt: (index: number) => FlujoChatMessage, total: number, from: number, to: number,
): Pick<MessagePage, 'begin' | 'end'> {
  const nextOfTalk = (index: number) => {
    let next = index;
    while (next < total && !belongsToTalk(messageAt(next))) next += 1;
    return next;
  };
  const cut: Pick<MessagePage, 'begin' | 'end'> = {};

  const first = nextOfTalk(from);
  if (from > 0 && first < to && !startsTurn(messageAt(first))) {
    let start = from - 1;
    while (start > 0 && !(belongsToTalk(messageAt(start)) && startsTurn(messageAt(start)))) start -= 1;
    start = nextOfTalk(start);
    if (start < from) {
      let turn: TurnBegin | undefined = turnBeginningWith(messageAt(start));
      for (let index = start; index < from; index += 1) turn = turnWith(turn, messageAt(index));
      cut.begin = turn;
    }
  }

  for (let next = nextOfTalk(to); next < total && !startsTurn(messageAt(next)); next = nextOfTalk(next + 1)) {
    cut.end = messageAt(next).id;
  }
  return cut;
}
