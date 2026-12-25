import type { ThreadEvent, ThreadOptions, UserInput } from '@openai/codex-sdk';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createLogger } from '@/utils/logger';
import { childQuietAllowanceMs } from '@/utils/process/settleChildProcess';
import { startOwnedCodexAppServer, assertCodexOwnedProcessRegistration, CodexAppServerRpcError, CodexAppServerRequestError } from './codexAppServerProcess';
import { codexRecord as record, codexFields as fields, codexId as id, parseCodexProtocolUsage, assertSupportedCodexServer, assertCodexActsThroughFlujo, codexApprovalAnswer, codexTurnFailure, CODEX_DECLINED_ELICITATION } from './codexProtocol';
import type { CodexUsageLike } from './codexUsage';
import type { ModelContextUsage } from '@/shared/types/model/contextUsage';
import type { CodexAsyncUserInputResult } from './codexUserInput';
import { roundLimit } from '@/shared/types/model/model';

const log = createLogger('backend/services/model/adapters/codexAppServerThread');

type Notification = { method?: string; params?: unknown };
type Child = Awaited<ReturnType<typeof startOwnedCodexAppServer>>;
type ListedTurn = { id: string; status: string; error: unknown; items: Record<string, unknown>[] };
const STREAM_METHODS = new Set(['turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'thread/tokenUsage/updated', 'error']);
/** Sent instead of the original input when Codex already has it but its
 * answer was cut off by a lost connection. */
export const CODEX_CONTINUE_AFTER_DROP = 'Continue the interrupted response from exactly where it stopped. Do not repeat content or tool calls already completed.';
/** Lost connections in a row, without a finished message or tool call in between,
 * that a turn reconnects after. Each reconnect first confirms what Codex received. */
const MAX_RECONNECTS = 2;
/** From here on Codex waits until FLUJO caught up with reading. */
const READ_AHEAD_BYTES = 8 * 1024 * 1024;
const DROPPED = Symbol('codex-connection-dropped');
function wireInput(prompt: string | UserInput[]) {
  return typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt.map(entry =>
    entry.type === 'local_image' ? { type: 'localImage', path: entry.path } : entry);
}
function listedTurn(value: unknown): ListedTurn[] {
  const turn = fields(value);
  return typeof turn.id !== 'string' || !turn.id ? [] : [{ id: turn.id, status: String(turn.status), error: turn.error,
    items: Array.isArray(turn.items) ? turn.items.map(fields) : [] }];
}
/** One input Codex works on in order: each prompt of the person, one after the other. */
const joinedInput = (prompts: (string | UserInput[])[]) => prompts.flatMap((prompt): UserInput[] =>
  typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt);
/** Whether Codex has the input is not known, but nothing speaks against asking again in a new conversation. */
const unconfirmed = (message: string) => Object.assign(new Error(message), { status: 502 });
const transportUnavailable = (error: unknown) => error instanceof Error && error.message === 'Owned Codex app-server transport is unavailable.';

/** Ordinary owned stdio. Native Originals retain their separate admission host.
 * Every input carries its own client id. When the connection drops after an
 * input may have reached Codex, the thread reconnects and looks that id up
 * before deciding anything: an input Codex has is never sent again, an input
 * it lacks is sent once more, and anything unconfirmable ends the turn.
 *
 * A finished answer always counts. Whatever else Codex sends that FLUJO does
 * not expect is skipped with a note in the log; only an action past FLUJO's
 * tools stops the run. Where Codex's own record of the conversation can then
 * differ from FLUJO's, `onNotResumable` makes the next turn start from the
 * saved chat.
 */
export function createCodexAppServerThread(input: {
  executable: string; env: NodeJS.ProcessEnv; config: Record<string, unknown>; options: ThreadOptions;
  developerInstructions: string; resumeThreadId?: string; outputSchema?: Record<string, unknown>;
  /** Codex speed tier for this thread (`default` or a tier the model lists). */
  serviceTier?: string;
  fork?: { threadId: string; lastTurnId: string; sessionId?: string };
  onUsage(total: CodexUsageLike, context: ModelContextUsage): void;
  /** Account-wide plan limits Codex reports during a run (one bucket per call). */
  onRateLimits?(rateLimits: unknown): void;
  onQuestion?(questions: unknown, signal: AbortSignal): Promise<unknown>;
  onAsyncQuestion?(questions: unknown, signal: AbortSignal): Promise<CodexAsyncUserInputResult>;
  beforeContinuation?(): Promise<void>;
  /** What FLUJO re-sends word for word whenever Codex compacts this
   * conversation: standing user instructions and receipts (#1091). */
  compactionCarry?(): string | undefined;
  /** Codex's record of this conversation can differ from FLUJO's: the next turn must start from the saved chat. */
  onNotResumable?(): void;
  /** Codex started or finished shortening the conversation by itself. */
  onCompacting?(active: boolean): void;
  maxTurns?: number;
}) {
  if (input.fork && input.resumeThreadId) throw new Error('Codex cannot fork and resume in the same dispatch.');
  const owner = Object.freeze({});
  let child: Child | undefined, threadId = input.resumeThreadId, activeTurnId: string | undefined;
  const closeProofs: Promise<void>[] = [];
  let closed = false, running = false, reconnecting = false;
  let awaitingAsyncInput = false;
  let closing: Promise<void> | undefined;
  let opening: Promise<void> | undefined;
  const lifecycle = new AbortController();
  const queue: Notification[] = [];
  let queueBytes = 0, wake: (() => void) | undefined;
  /** How long Codex may stay silent on this machine once its turn has to end. */
  let patienceMs = childQuietAllowanceMs(0);
  let inputSent = false;
  const noted = new Set<string>();
  const note = (kind: string) => {
    if (noted.has(kind)) return;
    noted.add(kind);
    log.warn('Codex sent something FLUJO cannot use; the run goes on', { kind, codex: runtimeVersion });
  };
  const messageText = new Map<string, string>();
  let totalUsage: CodexUsageLike | undefined;
  let usageUnknown = false;
  let completedTurnId: string | undefined;
  let nativeSessionId: string | undefined;
  let runtimeVersion: string | undefined;
  let resumedTurnIds = new Set<string>();
  const endedTurns = new Set<string>();
  /** Steers Codex has not shown in its turn yet, by client id. After a lost
   * connection their ids are looked up: one Codex accepted but did not keep is
   * sent once more, one it never accepted goes back to the pending inbox. */
  const openSteers = new Map<string, { prompt: string | UserInput[]; accepted: boolean; settle(found: boolean | Error): void }>();
  const settleSteer = (clientId: string, found: boolean | Error) => {
    openSteers.get(clientId)?.settle(found);
    openSteers.delete(clientId);
  };
  const settleAllSteers = (reason: string) => { for (const clientId of [...openSteers.keys()]) settleSteer(clientId, new Error(reason)); };
  const takeUndeliveredSteers = () => {
    const prompts = [...openSteers.values()].map(steer => steer.prompt);
    openSteers.clear();
    return prompts;
  };
  const enqueue = (message: Notification) => {
    // Legacy/diagnostic notifications are not consumed by this adapter. Do not
    // let their duplicate output exhaust the bounded application-event queue.
    if (!STREAM_METHODS.has(message.method ?? '')) return;
    const previous = queue.at(-1);
    const params = fields(message.params), prior = fields(previous?.params);
    let next = message;
    if (message.method === 'item/agentMessage/delta' && previous?.method === message.method
      && params.threadId === prior.threadId && params.turnId === prior.turnId && params.itemId === prior.itemId
      && typeof params.delta === 'string' && typeof prior.delta === 'string') {
      next = { ...message, params: { ...params, delta: prior.delta + params.delta } };
      queue.pop();
      queueBytes -= Buffer.byteLength(JSON.stringify(previous));
    }
    queue.push(next);
    queueBytes += Buffer.byteLength(JSON.stringify(next));
    if (queueBytes > READ_AHEAD_BYTES) child?.holdOutput(true);
    wake?.();
  };
  const dequeue = (): Notification | undefined => {
    const message = queue.shift();
    if (!message) return undefined;
    const waited = queueBytes > READ_AHEAD_BYTES;
    queueBytes -= Buffer.byteLength(JSON.stringify(message));
    if (waited && queueBytes <= READ_AHEAD_BYTES) child?.holdOutput(false);
    return message;
  };
  /** The newest turns, oldest first. Codex 0.164+ pages history through
   * thread/turns/list; a Codex that still returns full history inline (it
   * ignores excludeTurns) is read from the response instead. */
  const latestTurns = async (current: Child, thread: string, response: Record<string, unknown>,
    limit: number, itemsView: 'summary' | 'full'): Promise<ListedTurn[]> => {
    const inline = record(response.thread).turns;
    if (Array.isArray(inline) && inline.length) return inline.slice(-limit).flatMap(listedTurn);
    let page: Record<string, unknown>;
    try {
      page = record(await current.request('thread/turns/list', { threadId: thread, limit, sortDirection: 'desc', itemsView }));
    } catch (error) {
      // An older Codex without the turn list: nothing to skip or confirm.
      if (error instanceof CodexAppServerRpcError && Array.isArray(inline)) return [];
      throw error;
    }
    if (!Array.isArray(page.data)) throw new Error('Invalid Codex turn list.');
    return page.data.slice(0, limit).flatMap(listedTurn).reverse();
  };
  const startChild = async () => {
    // Features that create the CLI's code host are selected at process startup;
    // thread/start overrides alone do not remove that already-created host.
    const features = input.config.features === undefined ? {} : record(input.config.features);
    const startupPolicy = Object.entries(features).flatMap(([name, enabled]) => {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || typeof enabled !== 'boolean') throw new Error('Invalid ordinary Codex feature policy.');
      return ['-c', `features.${name}=${enabled}`];
    });
    return startOwnedCodexAppServer({ executable: input.executable, args: [...startupPolicy,
      ...(input.config.forced_login_method === 'chatgpt' ? ['-c', 'forced_login_method="chatgpt"'] : []),
      '-c', 'web_search="disabled"',
      '-c', `tools.experimental_request_user_input.enabled=${Boolean(input.onQuestion || input.onAsyncQuestion)}`,
      '-c', `features.default_mode_request_user_input=${Boolean(input.onQuestion || input.onAsyncQuestion)}`, 'app-server'],
      env: input.env, cwd: input.options.workingDirectory!, owner, signal: lifecycle.signal,
      register: async registration => {
        assertCodexOwnedProcessRegistration(registration, owner);
        closeProofs.push(registration.close);
      },
      // A connection FLUJO replaces is told to stop first; the transport
      // delivers nothing from it after that.
      onNotification: message => {
        if (message.method === 'account/rateLimits/updated') {
          // Account telemetry, not conversation output: it has no thread or
          // turn, and a failing reader must never end the user's run.
          try { input.onRateLimits?.(fields(message.params).rateLimits); } catch { /* Telemetry only. */ }
          return;
        }
        if (message.method === 'turn/completed') {
          const params = fields(message.params), endedId = fields(params.turn).id ?? activeTurnId;
          if (params.threadId === threadId && typeof endedId === 'string') {
            endedTurns.add(endedId);
            if (endedId === activeTurnId) activeTurnId = undefined;
          }
        }
        enqueue(message);
      },
      onRequest: async (request, signal) => {
        const params = fields(request.params);
        const expectedTurnId = activeTurnId, expectedThreadId = threadId;
        const owned = !closed && !signal.aborted && Boolean(expectedTurnId) && !endedTurns.has(expectedTurnId!)
          && params.threadId === expectedThreadId;
        // Codex's own approval prompts get a typed answer, never a transport
        // error. Declining is always safe; passing a FLUJO tool on to FLUJO's
        // gate needs the active turn (an MCP prompt may not name its turn).
        const approval = codexApprovalAnswer(request.method, params);
        if (approval) {
          if (!approval.forwardToFlujoGate) return approval.result;
          if (owned && (params.turnId == null || params.turnId === expectedTurnId)) return approval.result;
          return CODEX_DECLINED_ELICITATION;
        }
        if (!owned || !expectedTurnId || params.turnId !== expectedTurnId) {
          throw new CodexAppServerRequestError(-32602, 'User input does not belong to the active FLUJO turn.');
        }
        if (request.method !== 'item/tool/requestUserInput' || !input.onQuestion) {
          throw new CodexAppServerRequestError(-32601, 'This server action is not enabled in the FLUJO flow.');
        }
        const result = await input.onQuestion(params.questions, signal);
        if (closed || signal.aborted || activeTurnId !== expectedTurnId || threadId !== expectedThreadId || endedTurns.has(expectedTurnId)) {
          throw new CodexAppServerRequestError(-32602, 'The FLUJO turn ended before this answer.');
        }
        return result;
      },
    });
  };
  /** Newest turns read by the last open (resume/fork), oldest first. */
  let listedTurns: ListedTurn[] = [];
  const open = async (itemsView: 'summary' | 'full' = 'summary') => {
    if (closed) throw new Error('Codex conversation is closed.');
    if (child) return;
    if (opening) return opening;
    opening = (async () => {
    const startedAt = performance.now();
    const started = await startChild();
    child = started;
    if (closed) { await started.stop(); throw new Error('Codex conversation was cancelled during startup.'); }
    const initialized = await started.request('initialize', { clientInfo: { name: 'flujo_conversation', title: 'FLUJO', version: '1' },
      ...(input.onQuestion || input.onAsyncQuestion ? { capabilities: { experimentalApi: true } } : {}),
    });
    // A too-old program is refused before any thread exists, so no input is sent.
    runtimeVersion = assertSupportedCodexServer(initialized);
    patienceMs = childQuietAllowanceMs(performance.now() - startedAt);
    started.notify('initialized');
    const params = { model: input.options.model, cwd: input.options.workingDirectory,
      approvalPolicy: 'never', sandbox: 'read-only', config: input.config,
      developerInstructions: input.developerInstructions,
      ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
    };
    const forking = Boolean(input.fork && !threadId);
    const method = forking ? 'thread/fork' : threadId ? 'thread/resume' : 'thread/start';
    // Full history in resume/fork answers is deprecated for paged threads;
    // the newest turns come from thread/turns/list instead.
    const response = record(await started.request(method, {
      ...params, ...(forking ? { threadId: id(input.fork!.threadId), lastTurnId: id(input.fork!.lastTurnId), ephemeral: false, excludeTurns: true }
        : threadId ? { threadId, excludeTurns: true } : { ephemeral: false }),
    }));
    const received = id(record(response.thread).id);
    if (threadId && received !== threadId) throw new Error('Codex resumed a different conversation.');
    const priorTurns = method === 'thread/start' ? [] : await latestTurns(started, received, response, 4, itemsView);
    listedTurns = priorTurns;
    resumedTurnIds = new Set(priorTurns.map(turn => turn.id));
    if (forking) {
      const boundary = priorTurns.at(-1);
      const receivedSessionId = record(response.thread).sessionId;
      if (received === input.fork!.threadId || record(response.thread).forkedFromId !== input.fork!.threadId
        || boundary?.id !== input.fork!.lastTurnId || boundary.status !== 'completed'
        || typeof receivedSessionId !== 'string'
        || (receivedSessionId !== received && receivedSessionId !== input.fork!.sessionId)) {
        throw new Error('Codex fork did not preserve the requested completed-turn boundary and lineage.');
      }
      const cwd = typeof response.cwd === 'string' ? path.resolve(response.cwd) : '';
      const expectedCwd = path.resolve(input.options.workingDirectory!);
      if (response.model !== input.options.model || response.approvalPolicy !== 'never' || record(response.sandbox).type !== 'readOnly'
        || (process.platform === 'win32' ? cwd.toLowerCase() !== expectedCwd.toLowerCase() : cwd !== expectedCwd)) {
        throw new Error('Codex fork did not preserve the ordinary model, permission policy and workspace.');
      }
    }
    if (response.model != null && response.model !== input.options.model) throw new Error('Codex selected a different model.');
    if (record(response.thread).sessionId != null) nativeSessionId = id(record(response.thread).sessionId);
    threadId = received;
    })();
    await opening;
  };
  /** Start a new connection after the old one ended without FLUJO closing it.
   * The thread is resumed, never restarted, once Codex has named it. */
  const reconnect = async () => {
    const previous = child;
    reconnecting = true;
    try {
      if (previous) {
        previous.registration.requestStop();
        await previous.stop();
      }
      if (closed) throw new Error('Codex conversation closed before completion.');
      child = undefined; opening = undefined; activeTurnId = undefined;
      // Full items: the reconnect looks FLUJO's inputs up by their client ids.
      await open('full');
    } finally { reconnecting = false; }
  };
  const close = async () => {
    if (closing) return closing;
    closed = true;
    activeTurnId = undefined;
    wake?.();
    lifecycle.abort();
    settleAllSteers('Codex conversation closed before the steering input was confirmed.');
    closing = (async () => {
      // Birth/admission owns a child before open() returns it. Drain that owner
      // before reporting closure, even when cancellation interrupts admission.
      try { await opening; } catch (error) {
        // Aggregate startup failures include unconfirmed process closure.
        if (error instanceof AggregateError) throw error;
      }
      await child?.stop();
    })();
    await closing;
  };
  return Object.freeze({
    close,
    /** Settles once every Codex of this run and everything it left running ended; undefined when it never started. */
    whenClosed: () => closeProofs.length ? Promise.all(closeProofs).then(() => undefined) : undefined,
    usage: () => totalUsage,
    /** True when Codex never reported this turn's totals, or reported some FLUJO cannot read. */
    usageUnknown: () => usageUnknown,
    completedTurnId: () => completedTurnId,
    /** False while Codex cannot have received any input of this run. */
    inputSent: () => inputSent,
    nativeSessionId: () => nativeSessionId,
    /** Version the running app-server reported, once it has started. */
    runtimeVersion: () => runtimeVersion,
    canSteer: () => Boolean(child && activeTurnId && !closed && !awaitingAsyncInput && !reconnecting),
    /** Only a received rejection, or a reconnect that found the input missing,
     * permits returning input to the pending inbox. */
    async steer(prompt: string | UserInput[]): Promise<boolean> {
      if (!child || !threadId || !activeTurnId || closed || awaitingAsyncInput || reconnecting) return false;
      const expectedTurnId = activeTurnId, clientUserMessageId = randomUUID();
      const lookedUp = new Promise<boolean | Error>(settle => openSteers.set(clientUserMessageId, { prompt, accepted: false, settle }));
      try {
        await child.request('turn/steer', { threadId, expectedTurnId, input: wireInput(prompt), clientUserMessageId });
        const steer = openSteers.get(clientUserMessageId);
        if (steer) steer.accepted = true;
        return true;
      } catch (error) {
        if (error instanceof CodexAppServerRpcError) { openSteers.delete(clientUserMessageId); return false; }
        if (running && !closed && transportUnavailable(error)) {
          // The running turn reconnects and tells whether Codex has this input.
          const found = await lookedUp;
          if (typeof found === 'boolean') return found;
          error = found;
        }
        await close();
        throw error;
      }
    },
    async runStreamed(prompt: string | UserInput[], options: { signal?: AbortSignal }) {
      const events = (async function* (): AsyncGenerator<ThreadEvent> {
        if (running) throw new Error('A Codex turn is already active.');
        running = true;
        let stopNow!: (reason: unknown) => void;
        const stopped = new Promise<never>((_resolve, reject) => { stopNow = reject; });
        stopped.catch(() => {});
        const closedMeanwhile = () => stopNow(new Error('Codex conversation closed before completion.'));
        lifecycle.signal.addEventListener('abort', closedMeanwhile);
        const abort = () => {
          stopNow(options.signal!.reason);
          // Interrupt targets exactly the owned turn, then close even if RPC fails.
          wake?.();
          void (async () => {
            try { if (child && threadId && activeTurnId) await child.request('turn/interrupt', { threadId, turnId: activeTurnId }, 5000); }
            catch { /* Child closure is still mandatory. */ }
            finally { await close(); }
          })().catch(() => {});
        };
        options.signal?.addEventListener('abort', abort, { once: true });
        let questionController: AbortController | undefined;
        const cancelQuestion = () => questionController?.abort();
        lifecycle.signal.addEventListener('abort', cancelQuestion);
        options.signal?.addEventListener('abort', cancelQuestion);
        let finished = false;
        let reconnects = 0;
        const cancelled = () => Boolean(closed || options.signal?.aborted || lifecycle.signal.aborted);
        /** A lost connection FLUJO did not cause, while input may be in flight. */
        const isDrop = (error: unknown) => !(error instanceof CodexAppServerRpcError) && !cancelled()
          && transportUnavailable(error);
        /** Items that already ended, by turn: a repeated or late message about one changes nothing. */
        const endedItems = new Set<string>();
        const readUsage = (value: unknown) => {
          let usage: ReturnType<typeof parseCodexProtocolUsage>;
          try { usage = parseCodexProtocolUsage(value); } catch { usageUnknown = true; note('token count'); return; }
          totalUsage = usage.total;
          usageUnknown = false;
          input.onUsage(usage.total, usage.context);
        };
        const completed = () => ({ type: 'turn.completed', usage: totalUsage ?? { input_tokens: 0, output_tokens: 0 } }) as ThreadEvent;
        try {
          options.signal?.throwIfAborted();
          for (let attempt = 0; ; attempt++) {
            try { await Promise.race([open(), stopped]); break; } catch (error) {
              // Nothing has been sent yet, so one fresh start is always safe.
              if (attempt || cancelled() || !transportUnavailable(error)) throw error;
              child?.registration.requestStop();
              await child?.stop();
              child = undefined; opening = undefined;
            }
          }
          options.signal?.throwIfAborted();
          yield { type: 'thread.started', thread_id: threadId! };
          let nextInput = prompt;
          let turnCount = 0;
          const maxTurns = roundLimit(input.maxTurns) ?? Number.POSITIVE_INFINITY;
          /** After a drop: reconnect, then find which of these client ids Codex
           * recorded, and the turn that holds the first one. */
          const confirm = async (clientIds: string[]) => {
            if (++reconnects > MAX_RECONNECTS || !threadId) {
              throw unconfirmed('Codex lost its connection again, so FLUJO could not confirm what Codex received.');
            }
            await Promise.race([reconnect(), stopped]);
            const wanted = new Set([...clientIds, ...openSteers.keys()]);
            const found = new Set<string>();
            let turn: ListedTurn | undefined;
            for (const candidate of listedTurns) for (const item of candidate.items) {
              if (item.type !== 'userMessage' || typeof item.clientId !== 'string' || !wanted.has(item.clientId)) continue;
              found.add(item.clientId);
              if (item.clientId === clientIds[0]) turn = candidate;
            }
            for (const [clientId, steer] of [...openSteers]) if (found.has(clientId) || !steer.accepted) settleSteer(clientId, found.has(clientId));
            return { turn, found };
          };
          turns: while (true) {
            options.signal?.throwIfAborted();
            lifecycle.signal.throwIfAborted();
            if (turnCount) await input.beforeContinuation?.();
            options.signal?.throwIfAborted();
            lifecycle.signal.throwIfAborted();
            turnCount++;
            completedTurnId = undefined;
            const clientUserMessageId = randomUUID();
            const turnStart = () => {
              const turnInput = wireInput(nextInput);
              inputSent = true;
              return child!.request('turn/start', { threadId,
                model: input.options.model, effort: input.options.modelReasoningEffort,
                input: turnInput, clientUserMessageId, ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
              });
            };
            let currentTurnId: string | undefined;
            let recovered: ListedTurn | undefined;
            let carry: { clientId: string } | undefined;
            const carryIds = new Set<unknown>();
            const carryLost = () => { if (carry) { carry = undefined; input.onNotResumable?.(); } };
            /** Resolve a drop: the turn Codex holds for this input, or one
             * resend of an input Codex confirmed it does not have. */
            const settleDrop = async (): Promise<void> => {
              while (true) {
                const { turn, found } = await confirm([clientUserMessageId, ...(carry ? [carry.clientId] : [])]);
                if (carry && !found.has(carry.clientId)) carryLost();
                if (turn) { recovered = turn; currentTurnId = turn.id; return; }
                if (openSteers.size) nextInput = joinedInput([nextInput, ...takeUndeliveredSteers()]);
                try { currentTurnId = id(record(record(await turnStart()).turn).id); return; } catch (error) {
                  if (!isDrop(error)) throw error;
                }
              }
            };
            try {
              currentTurnId = id(record(record(await turnStart()).turn).id);
            } catch (error) {
              if (!isDrop(error)) throw error;
              await settleDrop();
            }
            if (!recovered) activeTurnId = endedTurns.has(currentTurnId!) ? undefined : currentTurnId;
            const activeTools = new Set<string>();
            let pendingQuestion: { text: string; questions: unknown[] } | undefined;
            /** Codex wrote its final answer, and nothing it did since says otherwise. */
            let answered = false;
            /** Judges live items and the items of a turn looked up after a lost connection alike, in their order. */
            const judge = (item: Record<string, unknown>) => {
              if (item.type === 'agentMessage') answered ||= item.phase === 'final_answer';
              // Codex answers new input and new results again; the carry is no question.
              else if (item.type === 'mcpToolCall' || (item.type === 'userMessage' && !carryIds.has(item.clientId))) answered = false;
            };
            let usageSeen = false;
            let reportedError: unknown;
            /** The turn has to end now: Codex was told so, or reported an error it does not retry. */
            let mustEnd = false;
            const endedItem = (itemId: string) => `${currentTurnId}:${itemId}`;
            const messageItem = (type: 'item.started' | 'item.completed', itemId: string, text: string, phase: unknown) => ({
              type, item: { id: itemId, type: 'agent_message', text,
                ...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}) },
            }) as ThreadEvent;
            yield { type: 'turn.started' };
            while (true) {
              options.signal?.throwIfAborted();
              if (recovered) {
                // Codex already holds this input. Show what it answered that
                // FLUJO had not seen, then finish or continue that turn.
                const turn = recovered;
                recovered = undefined;
                activeTurnId = undefined;
                resumedTurnIds.add(turn.id);
                answered = false;
                for (const item of turn.items) {
                  if (item.type !== 'agentMessage') { judge(item); continue; }
                  if (typeof item.text !== 'string' || item.questions != null) continue;
                  judge(item);
                  const itemId = typeof item.id === 'string' && item.id ? item.id : randomUUID();
                  if (endedItems.has(endedItem(itemId))) continue;
                  endedItems.add(endedItem(itemId));
                  messageText.delete(itemId);
                  yield messageItem('item.completed', itemId, item.text, item.phase);
                }
                const undelivered = takeUndeliveredSteers();
                if (!undelivered.length && (turn.status === 'completed' || answered)) {
                  if (turn.status === 'completed') completedTurnId = turn.id;
                  else input.onNotResumable?.();
                  // The reconnect replays this turn's totals when Codex has them;
                  // otherwise its usage is unknown, never guessed.
                  const replayed = queue.find(message => message.method === 'thread/tokenUsage/updated'
                    && fields(message.params).turnId === turn.id);
                  if (replayed) readUsage(fields(replayed.params).tokenUsage);
                  else usageUnknown = true;
                  yield completed();
                  finished = true;
                  break turns;
                }
                if (turn.status === 'failed' && turn.error != null) {
                  yield { type: 'turn.failed', error: codexTurnFailure(turn.error) };
                  finished = true;
                  break turns;
                }
                if (!['completed', 'interrupted', 'failed'].includes(turn.status)) {
                  throw unconfirmed('Codex still reports this turn as running elsewhere, so FLUJO could not confirm it.');
                }
                if (turnCount >= maxTurns) throw new Error('Codex reached the flow turn limit before the interrupted answer could continue.');
                nextInput = joinedInput([...(turn.status === 'completed' || answered ? [] : [CODEX_CONTINUE_AFTER_DROP]), ...undelivered]);
                messageText.clear();
                continue turns;
              }
              /** How the turn ended; `lost` when the connection ended first. */
              let end: Record<string, unknown> | undefined;
              if (!queue.length) {
                const silence = mustEnd ? setTimeout(() => child!.registration.requestStop(), patienceMs) : undefined;
                let woke: unknown;
                try {
                  woke = await Promise.race([
                    new Promise<void>(resolve => { wake = resolve; if (queue.length || options.signal?.aborted || closed) resolve(); }),
                    child!.registration.ended.then(() => DROPPED),
                  ]);
                } finally { clearTimeout(silence); }
                wake = undefined;
                options.signal?.throwIfAborted();
                if (closed) throw new Error('Codex conversation closed before completion.');
                if (woke === DROPPED && !queue.length) {
                  if (pendingQuestion || reportedError !== undefined || (answered && !openSteers.size)) end = { status: 'lost' };
                  else {
                    await settleDrop();
                    activeTools.clear();
                    if (!recovered) activeTurnId = endedTurns.has(currentTurnId!) ? undefined : currentTurnId;
                    continue;
                  }
                }
              }
              if (!end) {
                const message = dequeue();
                if (!message) continue;
                const method = message.method, params = fields(message.params), item = fields(params.item);
                const starts = method === 'item/started';
                if (starts || method === 'item/completed') assertCodexActsThroughFlujo(item);
                const turnId = method === 'turn/completed' ? fields(params.turn).id : params.turnId;
                if (params.threadId !== threadId || (turnId != null && turnId !== currentTurnId)) {
                  // Late totals of an earlier turn are expected; nothing of another turn belongs to this answer.
                  if (!resumedTurnIds.has(String(turnId))) note('message of another turn');
                  continue;
                }
                if (method === 'thread/tokenUsage/updated') {
                  usageSeen = true;
                  readUsage(params.tokenUsage);
                } else if (method === 'item/agentMessage/delta') {
                  const { itemId, delta } = params;
                  if (typeof itemId !== 'string' || typeof delta !== 'string') { note('piece of a message'); continue; }
                  if (endedItems.has(endedItem(itemId))) continue;
                  const text = (messageText.get(itemId) ?? '') + delta;
                  messageText.set(itemId, text);
                  yield { type: 'item.updated', item: { id: itemId, type: 'agent_message', text } };
                } else if (starts || method === 'item/completed') {
                  const itemId = typeof item.id === 'string' && item.id ? item.id : randomUUID();
                  if (endedItems.has(endedItem(itemId))) continue;
                  if (!starts) endedItems.add(endedItem(itemId));
                  const type = starts ? 'item.started' : 'item.completed';
                  if (!starts && (item.type === 'agentMessage' || item.type === 'mcpToolCall')) reconnects = 0;
                  if (item.type === 'agentMessage') {
                    if (typeof item.text !== 'string') { note('message without text'); continue; }
                    // Where FLUJO cannot ask, the question is a normal message: the person answers it in the chat.
                    if (item.questions != null && input.onAsyncQuestion && item.delivery === 'async' && Array.isArray(item.questions)
                      && !pendingQuestion && turnCount < maxTurns) {
                      // The generated question prose is represented by the local
                      // canonical question call/result, rather than a second final answer.
                      if (starts) continue;
                      pendingQuestion = { text: item.text, questions: item.questions };
                      awaitingAsyncInput = true;
                      questionController = new AbortController();
                      if (options.signal?.aborted || lifecycle.signal.aborted) questionController.abort();
                      // The person is asked once this turn has ended, and Codex is told to
                      // end it, unless a tool call still runs: that one ends first.
                      if (!activeTools.size) {
                        mustEnd = true;
                        if (!endedTurns.has(currentTurnId!)) {
                          try { await Promise.race([child!.request('turn/interrupt', { threadId, turnId: currentTurnId }, 5000), stopped]); }
                          catch (error) {
                            // A received rejection can race natural completion. Anything else
                            // leaves the turn unclear, and ending Codex ends it for certain.
                            if (!(error instanceof CodexAppServerRpcError) && !cancelled()) child!.registration.requestStop();
                          }
                        }
                      }
                      questionController.signal.throwIfAborted();
                      continue;
                    }
                    if (!starts) judge(item);
                    if (starts) messageText.set(itemId, item.text); else messageText.delete(itemId);
                    yield messageItem(type, itemId, item.text, item.phase);
                  } else if (item.type === 'mcpToolCall') {
                    if (starts) { activeTools.add(itemId); judge(item); } else activeTools.delete(itemId);
                    yield { type, item: { ...item, id: itemId, type: 'mcp_tool_call',
                      status: starts ? 'in_progress' : item.status === 'failed' ? 'failed' : 'completed' } } as ThreadEvent;
                  } else if (item.type === 'contextCompaction') {
                    input.onCompacting?.(starts);
                    // Codex's own summary decides alone what it keeps. Re-send
                    // FLUJO's standing instructions and receipts into this turn,
                    // where Codex adds them right after the compacted history.
                    const text = starts && !carry ? input.compactionCarry?.() : undefined;
                    if (text) {
                      carry = { clientId: randomUUID() };
                      carryIds.add(carry.clientId);
                      try {
                        await Promise.race([child!.request('turn/steer', { threadId, expectedTurnId: currentTurnId,
                          input: wireInput(text), clientUserMessageId: carry.clientId }), stopped]);
                      } catch (error) {
                        if (error instanceof CodexAppServerRpcError) carryLost();
                        else if (!isDrop(error)) throw error;
                      }
                    }
                  } else if (item.type === 'userMessage') {
                    if (!starts) continue;
                    judge(item);
                    if (carry && item.clientId === carry.clientId) carry = undefined;
                    if (typeof item.clientId === 'string') settleSteer(item.clientId, true);
                  } else if (item.type !== 'reasoning') {
                    note(`item ${typeof item.type === 'string' && /^[a-zA-Z]\w{0,63}$/.test(item.type) ? item.type : 'without a name'}`);
                  }
                } else if (method === 'error') {
                  // The turn's own end follows and decides: Codex can still answer.
                  if (params.willRetry !== true) { reportedError = params.error ?? {}; mustEnd = true; }
                } else end = fields(params.turn);
                if (!end) continue;
              }
              activeTurnId = undefined;
              // Codex dropped the carry it accepted: never reuse this thread.
              carryLost();
              if (activeTools.size) { input.onNotResumable?.(); note('tool call without an end'); }
              if (pendingQuestion && end.status !== 'failed') {
                options.signal?.throwIfAborted();
                lifecycle.signal.throwIfAborted();
                const outcome = await Promise.race([stopped,
                  input.onAsyncQuestion!(pendingQuestion.questions, questionController!.signal).then(result => ({ result }), (error: unknown) => ({ error }))]);
                options.signal?.throwIfAborted();
                lifecycle.signal.throwIfAborted();
                if ('result' in outcome && outcome.result.action !== 'decline') {
                  nextInput = outcome.result.text;
                  // Late totals for this ended turn are expected on the same
                  // connection. Its other output still cannot enter the new turn.
                  resumedTurnIds.add(currentTurnId!);
                  questionController = undefined;
                  awaitingAsyncInput = false;
                  messageText.clear();
                  continue turns;
                }
                if ('error' in outcome) {
                  if (!(outcome.error instanceof CodexAppServerRequestError)) throw outcome.error;
                  note('question');
                  input.onNotResumable?.();
                  yield messageItem('item.completed', randomUUID(), pendingQuestion.text, 'final_answer');
                }
                yield completed();
                finished = true;
                break turns;
              }
              const known = ['completed', 'failed', 'interrupted', 'lost'].includes(String(end.status));
              if (end.status === 'completed' || answered || (!known && end.error == null)) {
                if (end.status === 'completed') { if (!activeTools.size) completedTurnId = currentTurnId; }
                else {
                  input.onNotResumable?.();
                  if (end.status === 'lost' && !usageSeen) usageUnknown = true;
                  note(`end of a turn (${known ? end.status : 'unknown status'})`);
                }
                // Usage can be absent; absence must not erase protocol totals or fabricate entitlement.
                yield completed();
              } else {
                const error = end.error ?? reportedError;
                yield { type: 'turn.failed', error: error != null ? codexTurnFailure(error)
                  : { message: end.status === 'interrupted' ? 'Codex turn was interrupted.' : 'Codex turn failed.' } };
              }
              finished = true;
              break turns;
            }
          }
        } finally {
          cancelQuestion();
          lifecycle.signal.removeEventListener('abort', cancelQuestion);
          lifecycle.signal.removeEventListener('abort', closedMeanwhile);
          options.signal?.removeEventListener('abort', cancelQuestion);
          options.signal?.removeEventListener('abort', abort);
          running = false;
          awaitingAsyncInput = false;
          settleAllSteers('Codex turn ended before the steering input was confirmed.');
          if (!finished || options.signal?.aborted || activeTurnId) {
            const ending = close();
            // Whoever stopped the turn does not wait for the programs to end.
            if (options.signal?.aborted) ending.catch(() => {});
            else await ending;
          }
        }
      })();
      return { events };
    },
  });
}
