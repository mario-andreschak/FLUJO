import pick from 'lodash/pick';
import sumBy from 'lodash/sumBy';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage, TurnBegin, TurnPart } from '@/shared/types/chatPage';
import type { ChangedFileInTalk, TurnFile } from '@/shared/types/earlierFiles';
import { summarizeTokenMeter } from './tokenUsage';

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

/** What the AI used for these messages, also for tries that came to nothing. What it knew from before is left out, as in the details. */
export const tokensIn = (...messages: readonly FlujoChatMessage[]): number =>
  sumBy(messages, ({ usage, discardedUsage }) => sumBy([usage, discardedUsage], used => used ? summarizeTokenMeter(used).meterTotalTokens : 0));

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

const isKind = ({ status }: { status: string }, letter: string) => status.startsWith(letter);

/** A new file that was changed again is still new, and one that is gone again was never there. */
function together(earlier: TurnFile | undefined, later: TurnFile): TurnFile | undefined {
  if (!earlier || (earlier.back !== undefined && later.back === undefined)) return later;
  if (earlier.back === undefined && later.back !== undefined) return earlier;
  const { from: _from, ...both } = { ...later, calls: [...earlier.calls ?? [], ...later.calls ?? []] };
  if (isKind(earlier, 'A')) return isKind(later, 'D') ? undefined : { ...both, status: 'A' };
  if (isKind(earlier, 'D') && isKind(later, 'A')) return { ...both, status: 'M' };
  const from = isKind(earlier, 'R') ? earlier.from : later.from;
  return { ...both, status: isKind(earlier, 'R') && isKind(later, 'M') ? earlier.status : later.status, ...(from ? { from } : {}) };
}

const othersIn = ({ others }: TurnFile) => others ? others.back === undefined ? others.count : others.left ?? 0 : 0;

/** How many files were changed, without those the person took back. */
export const countOfFiles = (files: readonly TurnFile[]): number =>
  files.reduce((count, file) => count + (file.back === undefined ? 1 : 0) + othersIn(file), 0);

const asTurnFile = ({ call, ...change }: ChangedFileInTalk & TurnFile): TurnFile => (call === undefined ? change : { ...change, calls: [call] });

function parentPaths(file: string): string[] {
  const parents: string[] = [];
  for (let at = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')); at > 0; at = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))) {
    file = file.slice(0, at);
    parents.push(file);
  }
  return parents;
}

/** What changes made of files that others in the same turn had changed before. */
export function withFiles(files: TurnFile[], changed: readonly (ChangedFileInTalk | TurnFile)[] | undefined): TurnFile[] {
  if (!changed?.length) return files;
  const all = new Map(files.map(file => [file.path, file]));
  for (const change of changed.map(asTurnFile)) {
    const before = isKind(change, 'R') && change.from ? change.from : change.path;
    const earlier = all.get(before) ?? all.get(change.path);
    const now = together(earlier, change);
    const inForce = earlier?.others && change.others ? othersIn(earlier) + othersIn(change) : 0;
    const others = inForce > 0 ? { count: inForce } : change.others ?? earlier?.others;
    all.delete(before);
    if (now) all.set(now.path, others ? { ...now, others } : now);
    else all.delete(change.path);
  }
  const entries = [...all.values()];
  const above = new Set(entries.flatMap(({ path }) => parentPaths(path)));
  if (!entries.some(entry => above.has(entry.path) && !entry.others)) return entries;
  return entries
    .filter(entry => !above.has(entry.path) || Boolean(entry.others))
    .map((entry) => {
      const folderCalls = parentPaths(entry.path).flatMap((dir) => {
        const folder = all.get(dir);
        return folder && !folder.others && folder.back === entry.back ? folder.calls ?? [] : [];
      });
      return folderCalls.length > 0 ? { ...entry, calls: [...new Set([...folderCalls, ...entry.calls ?? []])] } : entry;
    });
}

export function turnBeginningWith({ id, timestamp }: FlujoChatMessage): TurnBegin {
  return { id, at: timestamp, steps: 0, files: [], tokens: 0 };
}

/** The turn with this message in it: a new one when it starts one, else the one `soFar`. */
export function turnWith(soFar: TurnBegin | undefined, message: FlujoChatMessage): TurnBegin | undefined {
  if (!belongsToTalk(message)) return soFar;
  const turn = startsTurn(message) ? turnBeginningWith(message) : soFar;
  const steps = stepsIn(message);
  const tokens = tokensIn(message);
  const { answeredBy } = message;
  if (!turn || (!steps && !tokens && !answeredBy && !message.changedFiles?.length)) return turn;
  return {
    ...turn, steps: turn.steps + steps, files: withFiles(turn.files, message.changedFiles),
    ...(turn.tokens === undefined ? {} : { tokens: turn.tokens + tokens }),
    ...(answeredBy ? { by: pick(answeredBy, 'kind', 'id', 'name', 'steps') } : {}),
  };
}

export function turnPartOf(messages: readonly FlujoChatMessage[]): TurnPart {
  const talk = messages.filter(belongsToTalk);
  const firstStart = talk.findIndex(startsTurn);
  const last = (firstStart < 0 ? talk : talk.slice(0, firstStart)).at(-1)?.id;
  const { id, at, ...work } = talk.slice(Math.max(0, talk.findLastIndex(startsTurn)))
    .reduce<TurnBegin>((turn, message) => turnWith(turn, message)!, { id: '', at: 0, steps: 0, files: [], tokens: 0 });
  return { ...work, ...(firstStart < 0 ? {} : { begin: { id, at } }), ...(last === undefined ? {} : { last }) };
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
