import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import pick from 'lodash/pick';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { CompletionAdapter, CompletionInput, CompletionResult } from '@/backend/services/model/adapters/types';
import type { Model } from '@/shared/types/model';
import type { GuidanceLevel } from '@/shared/types/model/guidanceChoice';
import type { HarnessPersonaToolPolicy, HarnessRuntimeSnapshot, HarnessToolReplay } from '@/shared/types/harnessIntegration';
import type { HarnessAnswerSource, HarnessToolTrace } from '@/shared/types/harness';
import type { OutsideWork } from './comparisonTools';
import { isSameTool, toolNameFromCall } from './toolAnswers';

/** Which AI did not answer in one step of a test, and which one worked in its place. */
export interface HarnessAsked {
  notAnswering?: Model;
  left?: Model;
  standIn?: { of: string; by: string };
}

/** What the AIs already said in a try that did not end. The next try takes it instead of asking again. */
export type HarnessEarlierAnswers = Map<string, { result: CompletionResult; trace: HarnessToolTrace[]; tools: HarnessToolReplay[] }>;

export interface HarnessExecutionScope {
  runtime: HarnessRuntimeSnapshot;
  tools: HarnessToolReplay[];
  calls: number;
  replayed: number;
  failed?: string;
  /** The error behind `failed`, with the status and waiting time its provider named. */
  failure?: unknown;
  failureKind?: 'tool-evidence' | 'dispatch' | 'limit';
  /** The tool or document that had no answer. */
  unanswered?: string;
  /** Answers a person wrote for this example. */
  givenAnswer?: (name: string) => string | undefined;
  /** FLUJO's own tools that run for real, such as tool search, stored results and the task list. */
  runsForReal?: (name: string) => boolean;
  /** Tools of apps the person lets really run in this test, as `app::tool`. */
  realTools?: readonly string[];
  /** Set to false, attached documents are not read from their apps. */
  realReads?: boolean;
  /** Of a choice between several AIs: the ones that answered. */
  answeredBy?: Set<string>;
  /** The run does something: it has not gone quiet. */
  activity?: () => void;
  outsideWork?: OutsideWork;
  resourceSnapshots?: Record<string, unknown>;
  resourceReads?: Map<string, Promise<unknown>>;
  kvBoards?: Record<string, import('@/shared/types/kvStore').KvRecord[]>;
  personaToolPolicy?: HarnessPersonaToolPolicy;
  prompts: Array<{ nodeId: string; hash: string; text: string }>;
  trace: HarnessToolTrace[];
  beforeCall: () => Promise<void>;
  afterCall: (tokens: number | null, completedCalls?: number) => Promise<void>;
  authorize: (model: Model) => Promise<void>;
  signal: AbortSignal;
  asked?: HarnessAsked;
  earlier?: HarnessEarlierAnswers;
  /** When this try began. One that goes on after a wait tells its agents the same time, so it asks the same questions. */
  begunAt?: Date;
  /** How often this try asked the same. */
  repeats?: Map<string, number>;
  /** Set for a comparison run, which has no recordings: tools of apps and helpers answer from the case or say they did not run. */
  comparison?: HarnessComparisonHooks;
}

export interface HarnessComparisonHooks {
  toolResult: (name: string) => string;
  reportedModels: Set<string>;
  /** One finished adapter call, with what its provider reported. */
  recordCall?: (call: HarnessComparisonCall) => void;
  /** The guidance level every step uses in this variant, instead of the one its model gets (#1701). */
  guidance?: GuidanceLevel;
}

export interface HarnessComparisonCall {
  model: Model;
  /** Model requests this adapter call made; self-orchestrating adapters make several. */
  dispatched: number;
  /** The completion's usage block as the adapter returned it, OpenRouter's `cost` included. */
  usage: unknown;
  /** The Claude Agent SDK's own cost estimate for this call. */
  sdkEstimateUsd?: number;
  systemChars: number;
  toolChars: number;
}
const root = globalThis as typeof globalThis & { __flujoHarnessExecution?: AsyncLocalStorage<HarnessExecutionScope> };
const scope = root.__flujoHarnessExecution ??= new AsyncLocalStorage<HarnessExecutionScope>();
export const getHarnessExecution = () => scope.getStore();
export const withHarnessExecution = <T>(value: HarnessExecutionScope, task: () => Promise<T>) => scope.run(value, task);
/** Replay advertises authored schemas without manufacturing mutation authority. */
export function harnessPersonaToolPolicy(personaId: string | undefined): HarnessPersonaToolPolicy | undefined {
  const current = getHarnessExecution();
  if (!current || !personaId) return undefined;
  if (current.runtime.personaAttribution?.personaId !== personaId) throw new Error('Persona replay identity changed.');
  return current.personaToolPolicy ?? { maintenanceMemoryProposal: false };
}
export const canonicalHarnessJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalHarnessJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalHarnessJson(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};
export const harnessDigest = (value: unknown) => createHash('sha256').update(canonicalHarnessJson(value)).digest('hex');

/**
 * Whether an evaluation answers this tool call instead of running it. Hand-offs always run, FLUJO's own tools only
 * touch the run they belong to, and calls to apps go on to the MCP service, which answers them (`replayHarnessTool`),
 * so tool search, stored results and the step's result limit work as in a real run.
 */
export function harnessAnswersTool(name: string, mcpTool: boolean): boolean {
  const current = getHarnessExecution();
  if (!current || mcpTool || isHandoffToolName(name)) return false;
  return !current.runsForReal?.(name);
}

const note = (current: HarnessExecutionScope, name: string, args: Record<string, unknown>, answeredBy: HarnessAnswerSource) => {
  current.trace.push({ name, arguments: args, matched: true, answeredBy });
  current.activity?.();
};

/** Counts a FLUJO tool an evaluation runs for real, so its calls show next to the answered ones. */
export function noteHarnessToolRun(name: string, args: Record<string, unknown>): void {
  const current = getHarnessExecution();
  if (current?.runsForReal?.(name)) note(current, name, args, 'flujo');
}

/** Shows a step that would reach a person or another agent, and did not. */
export function noteHarnessStandIn(name: string, args: Record<string, unknown>): void {
  const current = getHarnessExecution();
  if (current) note(current, name, args, 'stand-in');
}

function unanswered(current: HarnessExecutionScope, name: string): never {
  current.failed = `No recorded or given answer for ${name}. A test does not reach it.`;
  current.failureKind = 'tool-evidence';
  current.unanswered = name;
  throw new Error(current.failed);
}

function takeRecorded(current: HarnessExecutionScope, name: string, args: Record<string, unknown>): string | undefined {
  const called = toolNameFromCall(name);
  const wanted = canonicalHarnessJson(args);
  const same = (item: HarnessToolReplay) => canonicalHarnessJson(item.arguments) === wanted;
  let index = current.tools.findIndex(item => item.name === name && same(item));
  if (index < 0) index = current.tools.findIndex(item => !item.name.includes('::') && isSameTool(called, toolNameFromCall(item.name)) && same(item));
  if (index < 0) return undefined;
  const recorded = current.tools.splice(index, 1)[0];
  if (recorded.recordingId) current.tools = current.tools.filter(item => item.recordingId !== recorded.recordingId);
  return recorded.output;
}

/**
 * The answer of an app or helper in an evaluation, or null when the person lets this tool really run. Only the
 * server-owned scope can enter this; no flag of a request grants it.
 */
export function answerHarnessTool(name: string, args: Record<string, unknown>, mayRun = true): string | null {
  const current = getHarnessExecution();
  if (!current) throw new Error('No test is at work.');
  current.signal.throwIfAborted();
  if (current.comparison) {
    note(current, name, args, 'given');
    current.replayed++;
    return current.comparison.toolResult(name);
  }
  const recorded = takeRecorded(current, name, args);
  const answer = recorded ?? current.givenAnswer?.(name);
  if (answer !== undefined) {
    current.replayed++;
    note(current, name, args, recorded === undefined ? 'given' : 'recorded');
    return answer;
  }
  if (mayRun && current.realTools?.includes(name)) {
    note(current, name, args, 'real');
    return null;
  }
  current.trace.push({ name, arguments: args, matched: false });
  return unanswered(current, name);
}

/** Runs a real tool or reads a document. In a test, however long that takes, it is not a silence of the AI. */
export function withHarnessOutsideWork<T>(work: () => Promise<T>): Promise<T> {
  const outsideWork = getHarnessExecution()?.outsideWork;
  return outsideWork ? outsideWork(work) : work();
}

/** The same for tools that have no real side in an evaluation. */
export function replayHarnessTool(name: string, args: Record<string, unknown>): string {
  return answerHarnessTool(name, args, false)!;
}

/** Reads once, then gives every version the same response. A document of an app is only read when the test may. */
export async function harnessResourceSnapshot<T>(key: string, read: () => Promise<T>, document?: string): Promise<T> {
  const current = getHarnessExecution();
  if (!current) return read();
  const cache = current.resourceSnapshots ??= {};
  if (Object.hasOwn(cache, key)) return structuredClone(cache[key]) as T;
  if (document !== undefined && current.realReads === false) unanswered(current, document);
  const pending = current.resourceReads ??= new Map();
  if (!pending.has(key)) pending.set(key, withHarnessOutsideWork(read).then(result => (cache[key] = result)));
  return structuredClone(await pending.get(key)) as T;
}

function reachLimit(current: HarnessExecutionScope): never {
  current.failed = `The step asked its AI more than ${current.runtime.maxModelCallsPerProbe} times, the limit of this test.`;
  current.failureKind = 'limit';
  throw new Error(current.failed);
}

const nameOf = (model: Model) => model.displayName || model.name;

/** The step goes on with another AI, so what this one could not do does not end the try. A comparison is about this AI. */
export function leaveHarnessRequestToStandIn(model: Model): void {
  const current = getHarnessExecution();
  const { asked } = current ?? {};
  if (!current || !asked || asked.notAnswering?.id !== model.id) return;
  asked.left = model;
  current.failed = undefined;
  current.failure = undefined;
  current.failureKind = undefined;
}

function questionKey(current: HarnessExecutionScope, { model, messages, tools }: CompletionInput): string {
  const question = harnessDigest([model.id, messages.map(message => pick(message, ['role', 'content', 'tool_calls', 'tool_call_id'])), tools]);
  const repeats = current.repeats ??= new Map<string, number>();
  const before = repeats.get(question) ?? 0;
  repeats.set(question, before + 1);
  return `${question}:${before}`;
}

type Complete = CompletionAdapter['createCompletion'];
const asAdapter = (complete: Complete): CompletionAdapter => ({ createCompletion: complete, createStreamCompletion: complete });

/**
 * Counts and records the requests to one AI. `ofChoice`: the AI is one of several that stand in for each other, so the
 * test says which of them answered.
 */
export function recordHarnessRequests(adapter: CompletionAdapter, ofChoice = false): CompletionAdapter {
  const current = getHarnessExecution();
  if (!current) return adapter;
  const maxCalls = current.runtime.maxModelCallsPerProbe ?? Infinity;
  return asAdapter(async (input) => {
    current.signal.throwIfAborted();
    if (current.failed || ++current.calls > maxCalls) {
      if (!current.failed) reachLimit(current);
      throw new Error(current.failed);
    }
    await current.authorize(input.model);
    let dispatched = 1;
    const text = input.messages.filter(message => message.role === 'system' || message.role === 'developer')
      .map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n\n');
    current.prompts.push({ nodeId: input.nodeId ?? 'model', hash: harnessDigest(text), text });
    const question = current.earlier && questionKey(current, input);
    const known = question && current.earlier?.get(question);
    if (known) {
      current.trace.push(...known.trace);
      current.tools = structuredClone(known.tools);
      return known.result;
    }
    const traced = current.trace.length;
    await current.beforeCall();
    current.activity?.();
    const toolChars = JSON.stringify(input.tools ?? []).length;
    let sdkEstimateUsd: number | undefined;
    const onSessionEvent: CompletionInput['onSessionEvent'] = current.comparison ? event => {
      if (typeof event.accounting?.estimatedCostUsd === 'number') sdkEstimateUsd = event.accounting.estimatedCostUsd;
      input.onSessionEvent?.(event);
    } : input.onSessionEvent;
    const result = await adapter.createCompletion({ ...input,
      ...(Number.isFinite(maxCalls) ? { maxTurns: Math.min(input.maxTurns ?? maxCalls, maxCalls - current.calls + 1) } : {}),
      onSessionEvent,
      beforeModelDispatch: async () => {
        if (current.failed) throw new Error(current.failed);
        if (++current.calls > maxCalls) reachLimit(current);
        await current.authorize(input.model);
        await input.beforeModelDispatch?.();
        await current.beforeCall();
        current.activity?.();
        dispatched++;
      },
    });
    await current.afterCall(result.completion.usage?.total_tokens ?? null, dispatched);
    current.comparison?.recordCall?.({ model: input.model, dispatched, usage: result.completion.usage, sdkEstimateUsd,
      systemChars: text.length * dispatched, toolChars: toolChars * dispatched });
    current.activity?.();
    if (ofChoice) (current.answeredBy ??= new Set()).add(nameOf(input.model));
    if (question) current.earlier?.set(question, { result, trace: current.trace.slice(traced), tools: structuredClone(current.tools) });
    if (result.completion.model) current.comparison?.reportedModels.add(result.completion.model);
    return result;
  });
}

export const guardHarnessAdapter = (adapter: CompletionAdapter): CompletionAdapter => keepHarnessRequestsInside(recordHarnessRequests(adapter));

/** Keeps a request of a test inside the test, and ends the test when no AI answered it. */
export function keepHarnessRequestsInside(adapter: CompletionAdapter): CompletionAdapter {
  const current = getHarnessExecution();
  if (!current) return adapter;
  return asAdapter(async (input) => {
    try {
      if (current.failed) throw new Error(current.failed);
      const localToolExecutors = { ...input.localToolExecutors };
      const names = new Set([...Object.keys(localToolExecutors), ...(input.tools ?? []).map(tool => tool.function.name)]);
      for (const name of names) {
        const own = input.localToolExecutors?.[name];
        if (harnessAnswersTool(name, Boolean(input.toolNameMap?.[name]) && !own)) {
          localToolExecutors[name] = args => withHarnessExecution(current, async () => replayHarnessTool(name, args));
        } else if (own && current.runsForReal?.(name)) {
          localToolExecutors[name] = (args, context) => { noteHarnessToolRun(name, args); return own(args, context); };
        }
      }
      // Keep the engine's assembled messages, model settings and tool definitions.
      // Every executor with an effect outside this run is replaced where it is dispatched.
      const result = await adapter.createCompletion({ ...input,
        signal: current.signal, localToolExecutors, nativeToolPort: undefined, nativeOriginalProcessHost: undefined,
        codexSession: undefined, sessionResume: false, responsesSession: undefined,
        requestToolApproval: undefined, steering: undefined, consumeSteeringMessages: undefined,
        onModelDelta: delta => {
          current.activity?.();
          input.onModelDelta?.(delta);
        },
      });
      const { asked } = current;
      if (asked?.left) {
        asked.standIn = { of: nameOf(asked.left), by: nameOf(input.model) };
        (current.answeredBy ??= new Set()).add(nameOf(input.model));
      }
      return result;
    } catch (error) {
      // An outer engine retry must never issue a second physical request after an uncertain result.
      current.failed ??= `The request to the AI failed: ${error instanceof Error ? error.message : String(error)}`;
      current.failure ??= error;
      if (!current.failureKind && current.asked) current.asked.notAnswering = input.model;
      current.failureKind ??= 'dispatch';
      throw error;
    }
  });
}
