import { createHash } from 'node:crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { inShortTurns } from '@/utils/shortTurn';
import { toApiMessages } from '../buildNodeContext';
import type { ArchiveRange } from './archive';
import { FillMeter, requestFill, type ContextBudget } from './budget';
import { charactersForShare } from './charactersForShare';
import { calibrateBudget } from './calibration';
import {
  archiveReachesBoundary,
  CONTEXT_AUTHORITY_INSTRUCTION,
  CONTEXT_CHECKPOINT_VERSION,
  LAYER_SHARES,
  layerCharacters,
  MAX_STORED_TEXT,
  renderCheckpoint,
  sendingLayerCharacters,
  standingRulesWithin,
  summaryReachesBoundary,
  type ContextCheckpoint,
  type PreparedFold,
  type StandingRule,
} from './checkpoint';
import {
  clip, cutPoints, isTurnStart, messageText, ruleCandidates, ruleKey, setsLastingRule, standingRule, stepReceipt, tallyOf, toolCalls, turnEntry,
  type TurnTally,
} from './turns';

/** A request this full folds history into a new checkpoint before it is sent. */
export const ROLL_AT_FILL = 0.75;
/** After a fold, about this much of the newest history stays word for word. */
export const KEEP_FILL = 0.25;
/** Once a request is this close to its rolling point, the summary of the next fold is written ahead. */
const PREPARE_AT_SHARE = 0.8;
/** At most this much of the budget goes into one summary request. */
const SUMMARY_INPUT_SHARE = 0.4;
/** A message too large for any request is cut to at most this much, so the next steps still fit. */
const SINGLE_MESSAGE_SHARE = 0.5;

export const CONTEXT_AUTHORITY_ID = 'flujo-context-authority';
export const CONTEXT_CHECKPOINT_ID = 'flujo-context-checkpoint';

/**
 * What a fold may use besides the messages. Each returns undefined when it
 * could not do its part; the fold then keeps what it had.
 */
export interface TurnContextDeps {
  /** Merges the previous summary with newly folded turns. */
  summarize?: (input: { previousSummary: string; folded: string; maxCharacters: number }) => Promise<string | undefined>;
  /** Adds newly folded messages to the searchable archive. */
  archive?: (messages: FlujoChatMessage[], ranges: readonly ArchiveRange[]) => Promise<{ uri: string; ranges: ArchiveRange[] } | undefined>;
  /** Stores one message too large for any request; returns where it is. */
  storeWhole?: (message: FlujoChatMessage) => Promise<string | undefined>;
  /** The summary written ahead for this fold, asked for only when history has to fold. */
  prepared?: () => Promise<PreparedFold | undefined>;
  now?: () => number;
}

export interface TurnContextInput {
  /**
   * The step's projected history, oldest first. With `whole` it may begin where `previous` ends, after the
   * request of the turn that `previous` falls inside.
   */
  messages: FlujoChatMessage[];
  previous?: ContextCheckpoint;
  /** The same history from the beginning of the chat, for a fold that has to make up for an earlier one. */
  whole?: () => Promise<FlujoChatMessage[]>;
  budget: ContextBudget;
  /** The person asked to fold now ("/compact"). */
  force?: boolean;
  rollAtFill?: number;
  keepFill?: number;
  /** The step whose replies report the provider's own token counts. */
  reportedBy?: string;
}

export interface TurnContextResult {
  /** What to send. The input array itself when nothing needed changing. */
  wire: FlujoChatMessage[];
  /** The checkpoint in use; new when `rolled`. */
  checkpoint?: ContextCheckpoint;
  rolled: boolean;
  /** The checkpoint differs from the one passed in and must be saved. */
  checkpointChanged: boolean;
  /** Messages folded by this call. */
  foldedIds: string[];
  /** Messages sent shortened because one alone did not fit. */
  clippedIds: string[];
  fillBefore: number;
  fillAfter: number;
  summarized: boolean;
  /** The prepared fold this call used. */
  adopted?: PreparedFold;
}

function leadingSystemCount(messages: readonly FlujoChatMessage[]): number {
  let count = 0;
  while (count < messages.length && (messages[count].role === 'system' || messages[count].role === 'developer')) count++;
  return count;
}

function checkpointMessages(checkpoint: ContextCheckpoint, budget: ContextBudget): FlujoChatMessage[] {
  return [
    { id: CONTEXT_AUTHORITY_ID, role: 'system', content: CONTEXT_AUTHORITY_INSTRUCTION, timestamp: 0 },
    { id: CONTEXT_CHECKPOINT_ID, role: 'assistant', content: renderCheckpoint(checkpoint, budget), timestamp: checkpoint.createdAt },
  ];
}

class Measure {
  readonly meter: FillMeter;
  constructor(readonly budget: ContextBudget, leading: readonly FlujoChatMessage[]) {
    this.meter = new FillMeter(budget, toApiMessages([...leading]));
  }
  cost(message: FlujoChatMessage): number[] {
    return this.meter.costOf(message, () => toApiMessages([message]));
  }
  /** Weighs each message in short turns, once for all who ask later. */
  weigh(messages: readonly FlujoChatMessage[]): Promise<void> {
    return inShortTurns(messages, message => { this.cost(message); });
  }
  fill(messages: readonly FlujoChatMessage[]): number {
    const meter = this.meter.fork();
    for (const message of messages) meter.add(this.cost(message));
    return meter.fill();
  }
  fillAlone(messages: readonly FlujoChatMessage[]): number {
    const meter = new FillMeter(this.budget);
    for (const message of messages) meter.add(this.cost(message));
    return meter.fill();
  }
}

/**
 * Where to fold, as the index of the last folded message: the earliest turn
 * start whose turns, to the end, fit in `keepFill`; else the earliest step
 * boundary that keeps that much; else the newest boundary that is safe at all.
 * A fold never ends on a request: the request of a turn under way is sent
 * word for word anyway, so folding it alone would gain nothing.
 */
function chooseBoundary(messages: readonly FlujoChatMessage[], start: number, keepFill: number, measure: Measure): number | undefined {
  const safe = cutPoints(messages, start, messages.length);
  const tail = new FillMeter(measure.budget);
  let turnCut: number | undefined;
  let stepCut: number | undefined;
  let newestSafe: number | undefined;
  for (let index = messages.length - 1; index > start; index--) {
    tail.add(measure.cost(messages[index]));
    const boundary = index - 1;
    if (!safe[boundary] || isTurnStart(messages[boundary])) continue;
    newestSafe ??= boundary;
    if (tail.fill() > keepFill) break;
    stepCut = boundary;
    if (isTurnStart(messages[index])) turnCut = boundary;
  }
  return turnCut ?? stepCut ?? newestSafe;
}

function turnStartAtOrBefore(messages: readonly FlujoChatMessage[], index: number, floor: number): number | undefined {
  for (let position = index; position >= floor; position--) if (isTurnStart(messages[position])) return position;
  return undefined;
}

/** A turn's messages after its request, as steps: an assistant message and the results after it. */
function steps(messages: readonly FlujoChatMessage[]): FlujoChatMessage[][] {
  const out: FlujoChatMessage[][] = [];
  for (const message of messages) {
    if (message.role === 'assistant' || !out.length) out.push([message]);
    else out[out.length - 1].push(message);
  }
  return out;
}

/** The newest items within `maxCharacters`, in order, and how many older ones were dropped. */
function newestWithin<T>(items: readonly T[], size: (item: T) => number, maxCharacters: number): { kept: T[]; dropped: number } {
  let used = 0;
  let from = items.length;
  while (from > 0) {
    const next = used + size(items[from - 1]) + 1;
    if (next > maxCharacters && from < items.length) break;
    used = next;
    from--;
  }
  return { kept: items.slice(from), dropped: from };
}

/** The rules of both, each once, where it was last said. */
function mergeRules(previous: readonly StandingRule[], next: readonly StandingRule[]): StandingRule[] {
  const newer = new Set(next.map(rule => ruleKey(rule.text)));
  return [...previous.map(rule => standingRule(rule.id, rule.text)).filter(rule => !newer.has(ruleKey(rule.text))), ...next];
}

/** The turns with messages from `from` through `boundary`, each from its first message to its last (`end`). */
function turnsWithin(messages: readonly FlujoChatMessage[], leading: number, from: number, boundary: number): Array<{ start: number; end: number }> {
  const turns: Array<{ start: number; end: number }> = [];
  for (let start = turnStartAtOrBefore(messages, from, leading) ?? from; start <= boundary;) {
    let next = start + 1;
    while (next < messages.length && !isTurnStart(messages[next])) next++;
    turns.push({ start, end: next - 1 });
    start = next;
  }
  return turns;
}

/** Characters a layer share holds, sized by the folded messages' own text. */
function layerSizer(messages: readonly FlujoChatMessage[], start: number, boundary: number, budget: ContextBudget): (share: number) => number {
  const sample = messages.slice(Math.max(start, boundary - 8), boundary + 1).map(messageText).join('\n').slice(0, 4_096);
  return share => charactersForShare(budget, share, sample);
}

/** The standing rules a checkpoint keeps after folding these messages. */
async function foldedRules(
  folded: readonly FlujoChatMessage[],
  previous: ContextCheckpoint | undefined,
  chars: (share: number) => number,
): Promise<StandingRule[]> {
  const lasting: FlujoChatMessage[] = [];
  await inShortTurns(folded, message => { if (setsLastingRule(message)) lasting.push(message); });
  return standingRulesWithin(mergeRules(previous?.rules ?? [], ruleCandidates(lasting)),
    rule => rule.text.length, Math.max(4_096, chars(LAYER_SHARES.rules) * 2)).kept;
}

/** What a turn did up to `end`. What `previous` covers of it is counted there; `start` is the first message after that. */
function tallyOfTurn(messages: readonly FlujoChatMessage[], from: number, end: number, start: number, previous: ContextCheckpoint | undefined): TurnTally {
  const before = previous?.open?.id === messages[from].id ? previous.open.done : undefined;
  return tallyOf(messages.slice(before ? Math.max(from, start) : from, end + 1), before);
}

/** The line of a completed turn. */
function lineOfTurn(
  messages: readonly FlujoChatMessage[],
  turn: { start: number; end: number },
  start: number,
  previous: ContextCheckpoint | undefined,
  ordinal: number,
): string {
  const request = isTurnStart(messages[turn.start]) ? messages[turn.start] : undefined;
  return turnEntry(request, tallyOfTurn(messages, turn.start, turn.end, start, previous), ordinal);
}

interface FoldedTurn {
  start: number;
  end: number;
  /** Absent while the turn is under way. */
  line?: string;
}

/** The turns with messages from `from` through `boundary`, read in short turns; `start` is the first message this fold adds. */
async function readTurns(
  messages: readonly FlujoChatMessage[],
  leading: number,
  from: number,
  start: number,
  boundary: number,
  previous: ContextCheckpoint | undefined,
): Promise<FoldedTurn[]> {
  const turns = turnsWithin(messages, leading, from, boundary);
  let ordinal = (previous?.foldedTurns ?? 0) - turns.filter(turn => turn.end < start).length;
  const read: FoldedTurn[] = [];
  await inShortTurns(turns, turn => {
    read.push(turn.end <= boundary ? { ...turn, line: lineOfTurn(messages, turn, start, previous, ++ordinal) } : turn);
  });
  return read;
}

/** A fold that failed in part, or one of an older version, left something behind that only the chat itself still holds. */
function leftSomethingBehind(checkpoint: ContextCheckpoint, deps: Pick<TurnContextDeps, 'summarize' | 'archive'>): boolean {
  return Boolean((checkpoint.open && !checkpoint.open.done)
    || (deps.summarize && !summaryReachesBoundary(checkpoint))
    || (deps.archive && !(checkpoint.archiveRanges && archiveReachesBoundary(checkpoint))));
}

type ArchiveFields = Pick<ContextCheckpoint, 'archiveUri' | 'archiveRanges' | 'archivedThroughId'>;

/**
 * Adds to the archive every folded message it does not hold yet, from where
 * it last reached rather than from this fold's start, so the messages of a
 * fold whose archive write failed are added by the next write that works.
 * A failed write keeps the archive as it was.
 */
async function archiveFolded(
  messages: readonly FlujoChatMessage[],
  leading: number,
  start: number,
  boundary: number,
  previous: ContextCheckpoint | undefined,
  deps: TurnContextDeps,
): Promise<ArchiveFields> {
  const kept: ArchiveFields = previous?.archiveRanges ? {
    archiveUri: previous.archiveUri,
    archiveRanges: previous.archiveRanges,
    archivedThroughId: previous.archivedThroughId ?? previous.boundaryId,
  } : { archiveUri: previous?.archiveUri };
  if (!deps.archive) return kept;
  const reached = kept.archivedThroughId ? findIndexFromEnd(messages, kept.archivedThroughId, leading, start - 1) : -1;
  const holdsAll = kept.archiveRanges !== undefined && archiveReachesBoundary(previous!);
  const goesOn = holdsAll || reached >= leading;
  const from = holdsAll ? start : goesOn ? reached + 1 : leading;
  const stored = await deps.archive(messages.slice(from, boundary + 1), goesOn ? kept.archiveRanges ?? [] : []);
  return stored ? { archiveUri: stored.uri, archiveRanges: stored.ranges, archivedThroughId: messages[boundary].id } : kept;
}

/** What the running summary is told about one folded turn, or one step of the turn under way. */
interface FoldRecord {
  text: string;
  /** Index of the last message it covers. */
  end: number;
}

/** The records of the messages `from` through `boundary`, which `turns` are made of. */
function foldRecords(
  messages: readonly FlujoChatMessage[],
  turns: readonly FoldedTurn[],
  from: number,
  boundary: number,
): FoldRecord[] {
  return turns.flatMap((turn): FoldRecord[] => {
    if (turn.line !== undefined) return [{ text: turn.line, end: turn.end }];
    const request = isTurnStart(messages[turn.start]) ? messages[turn.start] : undefined;
    const underWay = `Still under way: "${request ? clip(messageText(request), 2_000, 'the archive') : ''}"`;
    let end = Math.max(from, turn.start + (request ? 1 : 0)) - 1;
    const done = steps(messages.slice(end + 1, boundary + 1)).flatMap((step): FoldRecord[] => {
      end += step.length;
      const receipts = stepReceipt(step);
      return receipts.length ? [{ text: receipts.join('\n'), end }] : [];
    });
    if (!done.length) return [{ text: underWay, end: boundary }];
    return [{ text: `${underWay}\n${done[0].text}`, end: done[0].end }, ...done.slice(1)];
  });
}

type SummaryFields = Pick<ContextCheckpoint, 'summary' | 'summarizedThroughId'>;

/**
 * Brings the running summary up to `boundary`, from where it last reached
 * rather than from this fold's start, so the turns of a fold whose summary
 * failed are in the next one: oldest first, in as many requests as their
 * size needs. A failed request with owed turns is asked again for a part of
 * them; when that fails too and a later one works, the model refuses what
 * they say, and the summary goes on without that part. New turns that fail
 * stay owed.
 */
async function summarizeFolded(
  messages: readonly FlujoChatMessage[],
  leading: number,
  start: number,
  boundary: number,
  previous: ContextCheckpoint | undefined,
  budget: ContextBudget,
  deps: TurnContextDeps,
  turnsFromStart?: readonly FoldedTurn[],
): Promise<{ fields: SummaryFields; summarized: boolean }> {
  const chars = layerSizer(messages, start, boundary, budget);
  let summary = previous?.summary ?? '';
  let reached = previous?.summarizedThroughId ?? (summary ? previous?.boundaryId : undefined);
  let summarized = false;
  if (deps.summarize) {
    const known = reached === undefined ? leading - 1 : findIndexFromEnd(messages, reached, leading, start - 1);
    const from = known < 0 && reached !== undefined ? start : known + 1;
    const turns = from === start ? turnsFromStart : undefined;
    const records = foldRecords(messages, turns ?? await readTurns(messages, leading, from, start, boundary, previous), from, boundary);
    const owed = records.filter(record => record.end < start).length;
    const room = chars(SUMMARY_INPUT_SHARE);
    let partEnd: number | undefined;
    for (let next = 0; next < records.length;) {
      let end = next + 1;
      for (let used = records[next].text.length; end < (partEnd ?? records.length) && used + records[end].text.length + 1 <= room; end++) {
        used += records[end].text.length + 1;
      }
      const written = await deps.summarize({
        previousSummary: summary,
        folded: records.slice(next, end).map(record => record.text).join('\n'),
        maxCharacters: chars(LAYER_SHARES.summary),
      });
      if (written?.trim()) {
        summary = clip(written, Math.min(chars(LAYER_SHARES.summary), MAX_STORED_TEXT - 1_024), 'the archive');
        reached = messages[end === records.length ? boundary : records[end - 1].end].id;
        summarized = true;
        next = end;
        partEnd = undefined;
      } else if (next >= owed) {
        break;
      } else if (partEnd === undefined) {
        partEnd = end > owed ? owed : next + Math.ceil((end - next) / 2);
      } else {
        next = end;
        partEnd = undefined;
      }
    }
  }
  return { fields: { summary, ...(reached ? { summarizedThroughId: reached } : {}) }, summarized };
}

async function fold(
  messages: readonly FlujoChatMessage[],
  leading: number,
  start: number,
  boundary: number,
  previous: ContextCheckpoint | undefined,
  budget: ContextBudget,
  deps: TurnContextDeps,
  prepared?: PreparedFold,
): Promise<{ checkpoint: ContextCheckpoint; summarized: boolean }> {
  const chars = layerSizer(messages, start, boundary, budget);
  const read = await readTurns(messages, leading, start, start, boundary, previous);
  const entries = read.flatMap(turn => turn.line ?? []);
  let open: ContextCheckpoint['open'];
  for (const turn of read) {
    if (turn.line !== undefined) continue;
    const request = isTurnStart(messages[turn.start]) ? messages[turn.start] : undefined;
    const id = messages[turn.start].id;
    const continuing = previous?.open?.id === id ? previous.open : undefined;
    open = {
      id,
      request: request ? clip(messageText(request), 65_536, 'the archive') : '',
      receipts: [...(continuing?.receipts ?? []),
        ...steps(messages.slice(Math.max(start, turn.start + (request ? 1 : 0)), boundary + 1)).flatMap(stepReceipt)],
      olderReceipts: continuing?.olderReceipts ?? 0,
      done: tallyOfTurn(messages, turn.start, boundary, start, previous),
    };
  }

  const rules = await foldedRules(messages.slice(start, boundary + 1), previous, chars);
  const turns = newestWithin([...(previous?.turns ?? []), ...entries], entry => entry.length,
    Math.max(8_192, chars(LAYER_SHARES.turns) * 2)).kept;
  if (open) {
    const receipts = newestWithin(open.receipts, receipt => receipt.length, Math.max(4_096, chars(LAYER_SHARES.open) * 2));
    const olderReceipts = (open.olderReceipts ?? 0) + receipts.dropped;
    open = { id: open.id, request: open.request, receipts: receipts.kept, ...(olderReceipts ? { olderReceipts } : {}), done: open.done };
  }

  const { fields, summarized } = prepared
    ? { fields: { summary: prepared.summary, summarizedThroughId: prepared.summarizedThroughId }, summarized: true }
    : await summarizeFolded(messages, leading, start, boundary, previous, budget, deps, read);
  const { archiveUri, archiveRanges, archivedThroughId } = await archiveFolded(messages, leading, start, boundary, previous, deps);

  return {
    checkpoint: {
      version: CONTEXT_CHECKPOINT_VERSION,
      boundaryId: messages[boundary].id,
      foldedMessages: (previous?.foldedMessages ?? 0) + boundary + 1 - start,
      foldedTurns: (previous?.foldedTurns ?? 0) + entries.length,
      ...fields,
      rules,
      turns,
      ...(open ? { open } : {}),
      ...(archiveUri ? { archiveUri } : {}),
      ...(archiveRanges ? { archiveRanges } : {}),
      ...(archivedThroughId ? { archivedThroughId } : {}),
      layerChars: layerCharacters({ summary: fields.summary, turns }, budget),
      createdAt: (deps.now ?? Date.now)(),
    },
    summarized,
  };
}

/** One message cut down to `maxCharacters`, saying where the whole is. */
function clipMessage(message: FlujoChatMessage, maxCharacters: number, where: string): FlujoChatMessage {
  const calls = toolCalls(message);
  if (calls.length) {
    const each = Math.max(256, Math.floor(maxCharacters / (calls.length + 1)));
    return {
      ...message,
      content: typeof message.content === 'string' ? clip(message.content, each, where) : message.content,
      tool_calls: calls.map(call => call.function.arguments.length <= each ? call : {
        ...call,
        function: { ...call.function, arguments: JSON.stringify({ flujo_shortened: clip(call.function.arguments, each, where) }) },
      }),
    } as FlujoChatMessage;
  }
  if (message.content === null || message.content === undefined) return message;
  return { ...message, content: clip(messageText(message), maxCharacters, where) } as FlujoChatMessage;
}

function findIndexFromEnd(messages: readonly FlujoChatMessage[], id: string, floor: number, from = messages.length - 1): number {
  for (let index = from; index >= floor; index--) if (messages[index].id === id) return index;
  return -1;
}

/** The person's request of the turn the checkpoint falls inside, sent word for word after the checkpoint. */
function openRequest(messages: readonly FlujoChatMessage[], checkpoint: ContextCheckpoint, boundary: number, leading: number): FlujoChatMessage | undefined {
  const open = checkpoint.open;
  if (!open?.request) return undefined;
  const index = findIndexFromEnd(messages, open.id, leading, boundary);
  return index >= 0 ? messages[index] : { id: open.id, role: 'user', content: open.request, timestamp: checkpoint.createdAt };
}

/** Changes when the checkpoint's summary or a message from `start` through `boundary` does. */
function foldSource(messages: readonly FlujoChatMessage[], start: number, boundary: number, checkpoint: ContextCheckpoint | undefined): string {
  return createHash('sha256')
    .update(JSON.stringify([checkpoint?.summary, toApiMessages(messages.slice(start, boundary + 1))]))
    .digest('hex');
}

/** Where a prepared fold ends, when it still fits this checkpoint and these messages. */
function preparedBoundary(
  messages: readonly FlujoChatMessage[],
  start: number,
  checkpoint: ContextCheckpoint | undefined,
  prepared: PreparedFold | undefined,
): number | undefined {
  if (!prepared?.summary || prepared.after !== checkpoint?.boundaryId) return undefined;
  const boundary = findIndexFromEnd(messages, prepared.boundaryId, start, messages.length - 2);
  return boundary >= start && prepared.source === foldSource(messages, start, boundary, checkpoint) ? boundary : undefined;
}

/** What a person's "/compact" folds now. */
export interface ForcedFoldPlan {
  /** Messages the fold adds to the checkpoint; empty when nothing can fold. */
  folded: FlujoChatMessage[];
  /** Messages sent word for word after the checkpoint. */
  kept: FlujoChatMessage[];
  /** Standing rules the checkpoint keeps. */
  rules: number;
}

/**
 * The fold "/compact" makes at the next model call, worked out without
 * writing anything: the same boundary as `buildTurnContext` with `force`.
 */
export async function planForcedFold(
  messages: readonly FlujoChatMessage[],
  previous: ContextCheckpoint | undefined,
  budget: ContextBudget,
): Promise<ForcedFoldPlan> {
  const leading = leadingSystemCount(messages);
  const boundary = previous ? findIndexFromEnd(messages, previous.boundaryId, leading) : -1;
  const checkpoint = boundary >= leading ? previous : undefined;
  const start = checkpoint ? boundary + 1 : leading;
  const measure = new Measure(budget, messages.slice(0, leading));
  await measure.weigh(messages.slice(start));
  const cut = chooseBoundary(messages, start, 0, measure);
  if (cut === undefined || cut < start) {
    const request = checkpoint && openRequest(messages, checkpoint, boundary, leading);
    return { folded: [], kept: [...(request ? [request] : []), ...messages.slice(start)], rules: checkpoint?.rules.length ?? 0 };
  }
  const turnStart = turnStartAtOrBefore(messages, cut, leading);
  const request = turnStart !== undefined && !isTurnStart(messages[cut + 1]) ? messages[turnStart] : undefined;
  return {
    folded: messages.slice(start, cut + 1),
    kept: [...(request ? [request] : []), ...messages.slice(cut + 1)],
    rules: (await foldedRules(messages.slice(start, cut + 1), checkpoint, layerSizer(messages, start, cut, budget))).length,
  };
}

/** A request being put together: its system messages, its checkpoint and every message after that. */
class OpenRequest {
  messages: FlujoChatMessage[];
  readonly leading: number;
  readonly system: FlujoChatMessage[];
  readonly budget: ContextBudget;
  readonly measure: Measure;
  /** The checkpoint is sent with smaller layers than it was saved with. */
  readonly resized: boolean;
  checkpoint: ContextCheckpoint | undefined;
  private boundary: number;

  constructor(private readonly input: TurnContextInput) {
    const { messages, previous, whole } = input;
    this.messages = messages;
    this.leading = leadingSystemCount(messages);
    this.system = messages.slice(0, this.leading);
    this.boundary = previous ? findIndexFromEnd(messages, previous.boundaryId, this.leading) : -1;
    const beginsAfterIt = Boolean(previous && whole) && this.boundary < this.leading;
    this.checkpoint = beginsAfterIt || this.boundary >= this.leading ? previous : undefined;
    if (beginsAfterIt) {
      const request = previous!.open?.request ? messages.findIndex(message => message.id === previous!.open!.id) : -1;
      this.boundary = Math.max(request, this.leading - 1);
    }
    const sent = [...this.system, ...(this.checkpoint ? checkpointMessages(this.checkpoint, input.budget) : []), ...this.kept()];
    this.budget = calibrateBudget(input.budget, sent, input.reportedBy);
    this.measure = new Measure(this.budget, this.system);
    const sizes = this.checkpoint?.layerChars && sendingLayerCharacters(this.checkpoint, this.budget);
    this.resized = Boolean(sizes) && sizes !== this.checkpoint!.layerChars;
    if (this.resized) this.checkpoint = { ...this.checkpoint!, layerChars: sizes };
  }

  /** Index of the first message after the checkpoint. */
  get start(): number {
    return this.checkpoint ? this.boundary + 1 : this.leading;
  }

  /** Every message sent word for word, the request of the turn under way first. */
  kept(): FlujoChatMessage[] {
    const after = this.messages.slice(this.start);
    const request = this.checkpoint && openRequest(this.messages, this.checkpoint, this.boundary, this.leading);
    return request ? [request, ...after] : after;
  }

  framed(tail: FlujoChatMessage[]): FlujoChatMessage[] {
    return this.checkpoint ? [...checkpointMessages(this.checkpoint, this.budget), ...tail] : tail;
  }

  async fills(): Promise<{ total: number; tail: number }> {
    await this.measure.weigh(this.messages.slice(this.start));
    return { total: this.measure.fill(this.framed(this.kept())), tail: this.measure.fillAlone(this.messages.slice(this.start)) };
  }

  /** Reads the chat from its beginning when the next fold has to make up for an earlier one. */
  async readWhatIsMissing(deps: Pick<TurnContextDeps, 'summarize' | 'archive'>): Promise<void> {
    if (!this.input.whole || this.messages !== this.input.messages || !this.checkpoint || !leftSomethingBehind(this.checkpoint, deps)) return;
    const whole = await this.input.whole();
    const next = this.messages[this.start];
    const boundary = (next ? findIndexFromEnd(whole, next.id, this.leading) : whole.length) - 1;
    if (boundary < this.leading) return;
    this.messages = whole;
    this.boundary = boundary;
  }

  foldInto(checkpoint: ContextCheckpoint, boundary: number): void {
    this.checkpoint = checkpoint;
    this.boundary = boundary;
  }
}

/**
 * The summary of the next fold, when the request is close to its rolling
 * point and `existing` does not hold it yet. It covers what the fold will
 * cover once the request has grown to that point. Changes nothing itself:
 * `buildTurnContext` uses it when history has to fold, so the request prefix
 * stays the same until then.
 */
export async function prepareFold(
  input: TurnContextInput,
  existing: PreparedFold | undefined,
  deps: Pick<TurnContextDeps, 'summarize'>,
): Promise<Omit<PreparedFold, 'cost'> | undefined> {
  const request = new OpenRequest(input);
  const { leading, checkpoint, budget } = request;
  const rollAt = input.rollAtFill ?? ROLL_AT_FILL;
  const { total, tail } = await request.fills();
  const keepFill = Math.max(0, (input.keepFill ?? KEEP_FILL) - Math.max(0, rollAt - total));
  if (total < rollAt * PREPARE_AT_SHARE || tail <= keepFill) return undefined;
  const after = checkpoint?.boundaryId;
  if (existing && existing.after === after
    && (!existing.summary || preparedBoundary(request.messages, request.start, checkpoint, existing) !== undefined)) return undefined;
  await request.readWhatIsMissing(deps);
  const { messages, start } = request;
  const boundary = chooseBoundary(messages, start, keepFill, request.measure);
  if (boundary === undefined || boundary < start) return undefined;
  const source = foldSource(messages, start, boundary, checkpoint);
  const { fields, summarized } = await summarizeFolded(messages, leading, start, boundary, checkpoint, budget, deps);
  return {
    ...(after ? { after } : {}),
    boundaryId: messages[boundary].id,
    source,
    ...(summarized ? fields : { summary: '' }),
  };
}

/**
 * The request for one model step: the leading system messages, the
 * checkpoint, and every message after the checkpoint word for word. Folds
 * history into a new checkpoint when the request passes `rollAtFill`, and
 * returns a request within every limit of the budget unless the leading system
 * messages alone exceed it. Between folds the request only grows at its end,
 * so provider caches and CLI sessions keep their prefix.
 */
export async function buildTurnContext(input: TurnContextInput, deps: TurnContextDeps = {}): Promise<TurnContextResult> {
  const rollAt = input.rollAtFill ?? ROLL_AT_FILL;
  const request = new OpenRequest(input);
  const { leading, system, budget, measure } = request;

  const before = await request.fills();
  const foldedIds: string[] = [];
  let summarized = false;
  let adopted: PreparedFold | undefined;
  let keepFill = input.force ? 0 : input.keepFill ?? KEEP_FILL;
  let current = before;
  const wantsFold = (attempt: number) => (Boolean(input.force) && attempt === 0)
    || (current.total > rollAt && current.tail > keepFill);
  for (let attempt = 0; attempt < 4 && wantsFold(attempt); attempt++) {
    await request.readWhatIsMissing(deps);
    const { messages, start, checkpoint } = request;
    const prepared = attempt === 0 && !input.force ? await deps.prepared?.() : undefined;
    const ahead = preparedBoundary(messages, start, checkpoint, prepared);
    const cut = ahead ?? chooseBoundary(messages, start, keepFill, measure);
    if (cut === undefined || cut < start) break;
    if (ahead === undefined) keepFill /= 2;
    else adopted = prepared;
    const result = await fold(messages, leading, start, cut, checkpoint, budget, deps, ahead === undefined ? undefined : prepared);
    for (let index = start; index <= cut; index++) foldedIds.push(messages[index].id);
    request.foldInto(result.checkpoint, cut);
    summarized ||= result.summarized;
    current = await request.fills();
  }
  const { checkpoint } = request;
  const rolled = foldedIds.length > 0;

  if (!checkpoint && before.total <= 1) {
    return {
      wire: input.messages, rolled: false, checkpointChanged: false, foldedIds: [], clippedIds: [],
      fillBefore: before.total, fillAfter: before.total, summarized: false,
    };
  }

  const tail = request.kept();
  const clippedIds: string[] = [];
  const assemble = () => [...system, ...request.framed(tail)];
  let wire = assemble();
  let fillAfter = requestFill(budget, toApiMessages(wire));
  const originals = new Map<number, { message: FlujoChatMessage; where: string; cuts: number }>();
  while (fillAfter > 1) {
    let largest = -1;
    let largestFill = 0;
    tail.forEach((message, index) => {
      if ((originals.get(index)?.cuts ?? 0) >= 3) return;
      const fill = measure.meter.fillOf(measure.cost(message));
      if (fill > largestFill) { largest = index; largestFill = fill; }
    });
    if (largest < 0) break;
    let original = originals.get(largest);
    if (!original) {
      const message = tail[largest];
      original = { message, where: await deps.storeWhole?.(message) ?? 'the saved conversation', cuts: 0 };
      originals.set(largest, original);
      clippedIds.push(message.id);
    }
    original.cuts++;
    const room = Math.max(0.005, Math.min(SINGLE_MESSAGE_SHARE, largestFill - (fillAfter - 1) - 0.02));
    tail[largest] = clipMessage(original.message,
      charactersForShare(budget, room, messageText(original.message).slice(0, 4_096)), original.where);
    wire = assemble();
    fillAfter = requestFill(budget, toApiMessages(wire));
  }

  return {
    wire, checkpoint, rolled, checkpointChanged: rolled || request.resized, foldedIds, clippedIds,
    fillBefore: before.total, fillAfter, summarized, ...(adopted ? { adopted } : {}),
  };
}
