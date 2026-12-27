import { randomUUID } from 'node:crypto';
import type { A2AFile, A2AInvokeResult, A2AJsonRpcResponse, A2AMessage, A2ATaskState } from '@/shared/types/a2a';
import { filesOf, readA2AReport, textOfArtifact, type A2AReport } from './protocol';
import { A2ACallError, a2aRequest, readWhole, textPieces } from './transport';
import { A2A_VERSION_HEADER, answerFromNewer, requestFor, type A2AMethod, type A2AVersion } from './versions';

/** The task an agent works on, as it named it. */
export interface A2ATaskRef {
  taskId: string;
  contextId?: string;
}

export interface A2ACall {
  message: string;
  /** Files that go along; the agent's card says which kinds it takes. */
  files?: readonly A2AFile[];
  /** The conversation there to go on in; the agent opens a new one without it. */
  contextId?: string;
  /** The task there that waits for this message. */
  taskId?: string;
  skillId?: string;
}

export interface A2ACallOptions {
  authToken?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  /** The agent's card offers streaming. */
  streaming?: boolean;
  /** The version of the protocol the agent's card names; 0.3 when left out. */
  version?: A2AVersion;
  /** The customer the agent's card wants named. */
  tenant?: string;
  /** True: keep trying to reach the agent until the caller stops. False: somebody else takes over when it is gone. */
  waitUntilReachable?: boolean;
  /** Called once the agent named the task it works on, so it can be found again after a restart. */
  onTask?: (task: A2ATaskRef) => Promise<void> | void;
  onText?: (text: string) => void;
  /** False while FLUJO keeps trying to reach the agent, true when it is back. */
  onReachable?: (reachable: boolean) => void;
}

const SILENCE_BEFORE_ASKING_MS = 60_000;
const CANCEL_ANSWER_WAIT_MS = 5_000;
const TRIES_BEFORE_ANOTHER_TAKES_OVER = 5;
/** An agent that already took the work may be at it while its line is gone: only a long silence gives the work to another. */
const SILENCE_BEFORE_ACCEPTED_WORK_MOVES_MS = 60 * 60_000;
const TASK_NOT_FOUND = -32001;
export const METHOD_NOT_FOUND = -32601;
const INTERNAL_RPC_ERROR = -32603;

function parseHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`"${raw}" is not an address. It starts with http:// or https://.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`"${raw}" is not an address of an agent. It starts with http:// or https://.`);
  }
  return parsed;
}

const isUnfinished = (state: A2ATaskState) => state === 'submitted' || state === 'working';

const NO_ANSWER: Partial<Record<A2ATaskState, string>> = {
  completed: 'The agent finished without writing an answer.',
  'input-required': 'The agent needs something from you, but did not say what.',
  'auth-required': 'The agent wants you to sign in there first.',
  canceled: 'The task was cancelled at the agent before it answered.',
  rejected: 'The agent declined the task without a reason.',
  failed: 'The agent failed without a reason.',
};

/** The answer of a task that is over, or the reason there is none. */
function answerOf(report: A2AReport): A2AInvokeResult {
  const answer = report.answer.trim();
  if ((report.state === 'completed' || report.state === 'input-required') && (answer || report.files?.length)) return { ...report, answer };
  const noReason = NO_ANSWER[report.state];
  throw new A2ACallError(noReason ? answer || noReason : `The agent answered with a state FLUJO does not know ("${report.state}").`);
}

function resultOf(text: string): unknown {
  let parsed: A2AJsonRpcResponse;
  try {
    parsed = JSON.parse(text) as A2AJsonRpcResponse;
  } catch {
    throw new A2ACallError('The agent answered in a form FLUJO does not understand.', 'interrupted');
  }
  if ('error' in parsed && parsed.error) {
    const { code, message } = parsed.error;
    throw new A2ACallError(message || `The agent answered with error ${code}.`, 'refused', code);
  }
  if (!('result' in parsed)) throw new A2ACallError('The agent answered in a form FLUJO does not understand.');
  return parsed.result;
}

/** The JSON-RPC results of an event stream, one by one. */
async function* streamedResults(response: Response): AsyncGenerator<Record<string, unknown>> {
  let buffer = '';
  let lookedAt = 0;
  const resultIn = (frame: string) => {
    const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    return data ? resultOf(data) as Record<string, unknown> : undefined;
  };
  for await (const piece of textPieces(response)) {
    buffer += piece;
    const frameEnd = /\r?\n\r?\n/g;
    frameEnd.lastIndex = lookedAt;
    let start = 0;
    for (let end = frameEnd.exec(buffer); end; end = frameEnd.exec(buffer)) {
      const result = resultIn(buffer.slice(start, end.index));
      start = frameEnd.lastIndex;
      if (result) yield result;
    }
    buffer = buffer.slice(start);
    // The end of a frame can itself be cut in two: at most three of its four characters are here.
    lookedAt = Math.max(0, buffer.length - 3);
  }
  const last = buffer.trim() ? resultIn(buffer) : undefined;
  if (last) yield last;
}

/** How much of `final` was already sent as `sent`, ignoring white space; undefined when `final` is another text. */
function alreadySent(sent: string, final: string): number | undefined {
  if (!sent) return undefined;
  let at = 0;
  const skipSpace = () => { while (at < final.length && /\s/.test(final[at])) at += 1; };
  for (const character of sent) {
    if (/\s/.test(character)) continue;
    skipSpace();
    if (!final.startsWith(character, at)) return undefined;
    at += character.length;
  }
  if (/\s$/.test(sent)) skipSpace();
  return at;
}

/** Pauses between two looks at a task that is still at work: 250 ms at first, five seconds in the end. */
const lookAgainMs = (looks: number) => Math.min(5_000, 250 * 2 ** Math.max(0, looks - 4));
/** Pauses between two tries to reach an agent: one second at first, five minutes in the end. */
export const tryAgainMs = (failures: number) => Math.min(5 * 60_000, 1_000 * 2 ** (failures - 1));

/** One question to an outside agent, from sending it to its answer. It ends when the agent is done or the caller stops. */
class A2AConversationTurn {
  private readonly requests = new AbortController();
  private stopped = false;
  private task: Partial<A2ATaskRef>;
  private named!: () => void;
  private readonly isNamed = new Promise<void>((resolve) => { this.named = resolve; });
  private sentText = '';
  private readonly artifacts = new Map<string, string>();
  private readonly artifactFiles = new Map<string, A2AFile[]>();
  private failures = 0;
  private silentSince = 0;
  private announced = false;

  constructor(private readonly url: URL, private readonly options: A2ACallOptions, task: Partial<A2ATaskRef> = {}) {
    this.task = task;
    if (task.taskId) this.named();
  }

  /** Runs `work`. Stop answers at once; the agent is told as soon as FLUJO knows which task it is. */
  async run(work: () => Promise<A2AInvokeResult>): Promise<A2AInvokeResult> {
    const { signal } = this.options;
    signal?.throwIfAborted();
    let onStop: (() => void) | undefined;
    const stop = new Promise<never>((_resolve, reject) => {
      onStop = () => {
        this.stopped = true;
        reject(signal!.reason);
      };
      signal?.addEventListener('abort', onStop, { once: true });
    });
    const working = work();
    try {
      return await Promise.race([working, stop]);
    } catch (error) {
      if (!signal?.aborted) throw error;
      void working.catch(() => undefined);
      throw new DOMException(await this.endThere(working), 'AbortError');
    } finally {
      if (onStop) signal?.removeEventListener('abort', onStop);
      void stop.catch(() => undefined);
      if (!signal?.aborted) this.requests.abort();
    }
  }

  private async endThere(working: Promise<unknown>): Promise<string> {
    if (!this.task.taskId) {
      void Promise.race([this.isNamed, working.catch(() => undefined)])
        .then(() => (this.task.taskId ? this.cancel() : undefined))
        .finally(() => this.requests.abort());
      return 'Stopped. The agent is told as soon as it says which task it works on.';
    }
    const accepted = await Promise.race([
      this.cancel(),
      new Promise<false>((resolve) => { setTimeout(() => resolve(false), CANCEL_ANSWER_WAIT_MS).unref?.(); }),
    ]);
    this.requests.abort();
    return accepted
      ? 'Stopped. The agent ended its task.'
      : 'Stopped here. The agent was asked to end its task, but did not confirm it.';
  }

  cancel(): Promise<boolean> {
    return this.rpc('tasks/cancel', { id: this.task.taskId }, new AbortController().signal).then(() => true, () => false);
  }

  private post(method: A2AMethod, params: Record<string, unknown>, accept: string, signal: AbortSignal): Promise<Response> {
    const { version = '0.3', tenant } = this.options;
    return a2aRequest(this.url.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept, [A2A_VERSION_HEADER]: version },
      body: JSON.stringify({ jsonrpc: '2.0', id: `rpc_${randomUUID()}`, ...requestFor(version, method, params, tenant) }),
      signal,
    }, this.options);
  }

  private read(result: unknown): unknown {
    return this.options.version === '1.0' ? answerFromNewer(result) : result;
  }

  private async rpc(method: A2AMethod, params: Record<string, unknown>, signal = this.requests.signal): Promise<unknown> {
    return this.read(resultOf(await readWhole(await this.post(method, params, 'application/json', signal))));
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const { signal } = this.requests;
      const over = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', over);
        if (this.stopped) reject(this.options.signal?.reason);
        else resolve();
      }, ms);
      timer.unref?.();
      if (signal.aborted) over();
      else signal.addEventListener('abort', over, { once: true });
    });
  }

  private reached(): void {
    if (this.failures > 1) this.options.onReachable?.(true);
    this.failures = 0;
  }

  /** A short hiccup shows nothing; from the second failure in a row the person sees that FLUJO keeps trying. */
  private async failedToReach(error: A2ACallError): Promise<void> {
    this.failures += 1;
    if (this.failures === 1) this.silentSince = Date.now();
    const isSilentForLong = this.task.taskId
      ? Date.now() - this.silentSince >= SILENCE_BEFORE_ACCEPTED_WORK_MOVES_MS
      : this.failures > TRIES_BEFORE_ANOTHER_TAKES_OVER;
    if (isSilentForLong && this.options.waitUntilReachable === false) throw error;
    if (this.failures === 2) this.options.onReachable?.(false);
    await this.pause(tryAgainMs(this.failures));
  }

  private async note(report: Pick<A2AReport, 'taskId' | 'contextId'>): Promise<void> {
    this.task = { ...this.task, ...(report.contextId ? { contextId: report.contextId } : {}), ...(report.taskId ? { taskId: report.taskId } : {}) };
    const { taskId, contextId } = this.task;
    if (!report.taskId || !taskId || this.announced) return;
    this.announced = true;
    this.named();
    if (!this.stopped) await this.options.onTask?.({ taskId, ...(contextId ? { contextId } : {}) });
  }

  async ask(call: A2ACall): Promise<A2AInvokeResult> {
    const metadata = call.skillId ? { metadata: { skillId: call.skillId } } : {};
    const message: A2AMessage = {
      kind: 'message',
      messageId: `msg_${randomUUID()}`,
      role: 'user',
      parts: [{ kind: 'text', text: call.message }, ...(call.files ?? []).map((file) => ({ kind: 'file' as const, file }))],
      ...(call.contextId ? { contextId: call.contextId } : {}),
      ...(call.taskId ? { taskId: call.taskId } : {}),
      ...metadata,
    };
    for (;;) {
      try {
        if (this.options.streaming) return await this.stream({ message, ...metadata });
        return await this.settle(await this.rpc('message/send', { message, configuration: { blocking: false }, ...metadata }));
      } catch (error) {
        const mayWait = this.options.waitUntilReachable && error instanceof A2ACallError && error.failure === 'not-delivered';
        if (!mayWait || this.stopped) throw error;
        await this.failedToReach(error);
      }
    }
  }

  private async settle(result: unknown): Promise<A2AInvokeResult> {
    this.reached();
    const report = readA2AReport(result);
    await this.note(report);
    if (!isUnfinished(report.state)) return this.finish(report);
    if (!this.task.taskId) throw new A2ACallError('The agent took the question, but did not say how to ask for the answer.');
    return this.follow();
  }

  /** Asks for the state of the task until it is over. Reading it again is always safe, so no hiccup ends it. */
  async follow(): Promise<A2AInvokeResult> {
    for (let looks = 1; ; looks += 1) {
      await this.pause(lookAgainMs(looks));
      const report = await this.look();
      if (report && !isUnfinished(report.state)) return this.finish(report);
    }
  }

  private async look(): Promise<A2AReport | undefined> {
    try {
      const report = readA2AReport(await this.rpc('tasks/get', { id: this.task.taskId }));
      this.reached();
      await this.note(report);
      return report;
    } catch (error) {
      if (!(error instanceof A2ACallError)) throw error;
      if (error.failure === 'refused' && error.rpcCode !== INTERNAL_RPC_ERROR) {
        throw error.rpcCode === TASK_NOT_FOUND
          ? new A2ACallError('The agent no longer knows the task it was working on. Ask it again.', 'refused', TASK_NOT_FOUND)
          : error;
      }
      await this.failedToReach(error);
      return undefined;
    }
  }

  private async stream(params: Record<string, unknown>): Promise<A2AInvokeResult> {
    const response = await this.post('message/stream', params, 'text/event-stream, application/json', this.requests.signal);
    this.reached();
    if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      return this.settle(this.read(resultOf(await readWhole(response))));
    }
    const results = streamedResults(response);
    let canAskForState = true;
    let next = results.next();
    try {
      for (;;) {
        const heard = await this.withinSilence(next);
        if (heard) {
          if (heard.done) break;
          this.reached();
          const report = await this.hear(this.read(heard.value) as Record<string, unknown>);
          if (report) return this.finish(await this.withItsAnswer(report));
          next = results.next();
        } else if (this.task.taskId && canAskForState) {
          const report = await this.look().catch((error: unknown) => {
            if (!(error instanceof A2ACallError) || error.rpcCode !== METHOD_NOT_FOUND) throw error;
            canAskForState = false;
            return undefined;
          });
          if (report && !isUnfinished(report.state)) return this.finish(report);
        }
      }
    } catch (error) {
      if (!(error instanceof A2ACallError) || error.failure !== 'interrupted') throw error;
    } finally {
      void next.catch(() => undefined);
      void results.return(undefined).catch(() => undefined);
    }
    if (!this.task.taskId) {
      throw new A2ACallError('The connection ended before the agent said which task it works on. Ask it again.', 'interrupted');
    }
    return this.follow();
  }

  private withinSilence<T>(next: Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout>;
    const silence = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), SILENCE_BEFORE_ASKING_MS);
      timer.unref?.();
    });
    return Promise.race([next, silence]).finally(() => clearTimeout(timer));
  }

  /** Takes in one streamed event; answers the last report when it ends the task. */
  private async hear(event: Record<string, unknown>): Promise<A2AReport | undefined> {
    if (event.kind === 'message' || event.kind === 'task') {
      const report = readA2AReport(event);
      await this.note(report);
      return isUnfinished(report.state) ? undefined : report;
    }
    await this.note({
      ...(typeof event.taskId === 'string' ? { taskId: event.taskId } : {}),
      ...(typeof event.contextId === 'string' ? { contextId: event.contextId } : {}),
    });
    if (event.kind === 'artifact-update' && event.artifact && typeof event.artifact === 'object') {
      this.hearArtifact(event.artifact as Record<string, unknown>, event.append === false);
    }
    if (event.kind !== 'status-update' || event.final !== true) return undefined;
    const report = readA2AReport({ kind: 'task', status: event.status });
    return isUnfinished(report.state) ? undefined : report;
  }

  private hearArtifact(artifact: Record<string, unknown>, replaces: boolean): void {
    const id = typeof artifact.artifactId === 'string' ? artifact.artifactId : '';
    const text = textOfArtifact(artifact);
    const before = this.artifacts.get(id);
    this.send(replaces && before !== undefined && text.startsWith(before) ? text.slice(before.length) : text);
    this.artifacts.set(id, replaces ? text : `${before ?? ''}${text}`);
    this.artifactFiles.set(id, [...(replaces ? [] : this.artifactFiles.get(id) ?? []), ...filesOf(artifact)]);
  }

  private send(text: string): void {
    if (!text) return;
    this.sentText += text;
    this.options.onText?.(text);
  }

  /** Some agents end the stream of a finished task without its text; the task itself has it. */
  private async withItsAnswer(report: A2AReport): Promise<A2AReport> {
    if (report.state !== 'completed' || report.answer || this.sentText || this.filesIn(report).length || !this.task.taskId) return report;
    let whole: A2AReport | undefined;
    while (!whole) whole = await this.look();
    return whole;
  }

  private filesIn(report: A2AReport): A2AFile[] {
    return report.files?.length ? report.files : [...this.artifactFiles.values()].flat();
  }

  /** The whole answer: what was streamed, and what only the last report has. */
  private finish(report: A2AReport): A2AInvokeResult {
    const { taskId, contextId } = this.task;
    const streamed = this.sentText.trim();
    const files = this.filesIn(report);
    const answer = answerOf({ ...report, files, answer: report.answer || (report.state === 'completed' ? streamed : '') });
    const known = alreadySent(this.sentText, answer.answer);
    const rest = known === undefined ? answer.answer : answer.answer.slice(known);
    if (rest.trim()) this.send(this.sentText && known === undefined ? `\n\n${rest.trim()}` : rest);
    return {
      answer: this.sentText.trim(),
      state: answer.state,
      ...(files.length ? { files } : {}),
      ...(contextId ? { contextId } : {}),
      ...(taskId ? { taskId } : {}),
    };
  }
}

/** Asks an outside agent and follows its work until it answered or the caller stops. */
export function invokeA2AEndpoint(endpointUrl: string, call: A2ACall, options: A2ACallOptions = {}): Promise<A2AInvokeResult> {
  const turn = new A2AConversationTurn(parseHttpUrl(endpointUrl), options, {
    ...(call.taskId ? { taskId: call.taskId } : {}),
    ...(call.contextId ? { contextId: call.contextId } : {}),
  });
  return turn.run(() => turn.ask(call));
}

/** Asks an agent to end a task nobody waits for any more. */
export async function cancelA2ATask(endpointUrl: string, taskId: string, options: Pick<A2ACallOptions, 'authToken' | 'fetcher' | 'version' | 'tenant'>): Promise<void> {
  await new A2AConversationTurn(parseHttpUrl(endpointUrl), options, { taskId }).cancel();
}

/** Goes on waiting for a task the agent already works on, such as one from before a restart. */
export function followA2ATask(endpointUrl: string, task: A2ATaskRef, options: A2ACallOptions = {}): Promise<A2AInvokeResult> {
  const turn = new A2AConversationTurn(parseHttpUrl(endpointUrl), options, task);
  return turn.run(() => turn.follow());
}
