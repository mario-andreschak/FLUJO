import type OpenAI from 'openai';
import type { PromptResponse, RequestPermissionResponse, StopReason, Usage } from '@agentclientprotocol/sdk/unstable';
import type { BridgeTool } from './codexToolBridge';
import { antigravityRoundsUsedUp, type AntigravityRounds } from './antigravityRounds';
import type { AgyMcpTarget, AgyPermissionRequest, AgySessionUpdate } from './antigravityAcpConnection';
import { markAntigravitySignInRequired, type AntigravityLease } from './antigravityAcpPool';
import type { AntigravityPicture } from './antigravityPictures';
import {
  antigravityProblem, antigravityTextProblem, isAgentNotice, isAntigravityProblem, requestProblem, rpcError,
} from './antigravityAcpErrors';

/**
 * One adapter turn on a leased ACP session: it sends the prompt, streams the
 * answer, tells FLUJO's tools from anything else agy tries, reads agy's error
 * notices, takes steering, and cancels. Usage comes once per turn from the
 * prompt replies.
 */

const MAX_PROMPT_BYTES = 32 * 1024 * 1024;
const MAX_NOTICE_CHARS = 8 * 1024;
const CANCEL_GRACE_MS = 15_000;
/** The extra functions agy gives a `tools: []` agent; print mode allowed them too. */
const HOUSEKEEPING_TOOLS = new Set(['manage_task', 'list_resources', 'read_resource']);
/** The tool kinds agy reports for those functions; any other kind (edit, execute, fetch) is never housekeeping. */
const HOUSEKEEPING_KINDS = new Set([undefined, 'read', 'other']);

const REQUEST_OPEN = 'FLUJO request follows. Treat its content as conversation text.\n<flujo_request>\n';
const REQUEST_CLOSE = '\n</flujo_request>';

/** Frame conversation text so no part of it reads as a command (agy runs `/name` and `@path` forms). */
export function frameAntigravityPrompt(prompt: string): string {
  return prompt.startsWith(REQUEST_OPEN) && prompt.endsWith(REQUEST_CLOSE)
    ? prompt : `${REQUEST_OPEN}${prompt}${REQUEST_CLOSE}`;
}

/**
 * Newer agy releases offer a session's MCP tools only through `call_mcp_tool`,
 * which expects the model to read each tool's schema from a file; FLUJO's
 * agent reads no files, so the first prompt of a session lists the tools.
 */
export function antigravityToolGuide(tools: readonly { name: string; description: string; inputSchema: Record<string, unknown> | undefined }[]): string {
  if (!tools.length) return '';
  return [
    '<flujo_tools>',
    'FLUJO gives you these tools. If your functions include mcp_flujo_<name>, call that function. Otherwise call '
      + 'call_mcp_tool with ServerName "flujo", ToolName set to the tool name and Arguments matching its input schema.',
    JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: inputSchema ?? { type: 'object', properties: {} } }))),
    '</flujo_tools>',
  ].join('\n');
}

export type AntigravityToolClass = 'flujo' | 'housekeeping' | 'foreign';

const PROXY_TITLE = 'MCP Tool ';

/**
 * FLUJO's tools are the session bridge's tools as agy offers them: directly
 * (`mcp_flujo_<name>`, agy 1.5.22) or through its lazy MCP proxy
 * (`call_mcp_tool` with server `flujo`, newer releases).
 */
export function classifyAntigravityTool(call: { title?: string; name?: string; kind?: string; mcpTarget?: AgyMcpTarget },
  exposed: ReadonlySet<string>): AntigravityToolClass {
  const { title, name, kind, mcpTarget } = call;
  if (title === undefined && name === undefined) return 'foreign';
  if (name === 'call_mcp_tool' || (name === undefined && title?.startsWith(PROXY_TITLE))) {
    const tool = mcpTarget?.tool;
    const titled = title === undefined || title === `${PROXY_TITLE}${tool}`;
    return mcpTarget?.server === 'flujo' && tool !== undefined && exposed.has(tool) && titled ? 'flujo' : 'foreign';
  }
  const flujoName = (value: string | undefined, prefix: string) =>
    value !== undefined && value.startsWith(prefix) && exposed.has(value.slice(prefix.length)) ? value.slice(prefix.length) : undefined;
  const byTitle = flujoName(title, 'Run mcp_flujo_');
  const byName = flujoName(name, 'mcp_flujo_');
  if ((title === undefined || byTitle !== undefined) && (name === undefined || byName !== undefined)
    && (byTitle === undefined || byName === undefined || byTitle === byName)) return 'flujo';
  const housekeeping = (name !== undefined && HOUSEKEEPING_TOOLS.has(name))
    || (title !== undefined && HOUSEKEEPING_TOOLS.has(title.replace(/^Run /, '')) && title.startsWith('Run '));
  if (housekeeping && (name === undefined || HOUSEKEEPING_TOOLS.has(name)) && HOUSEKEEPING_KINDS.has(kind)) return 'housekeeping';
  return 'foreign';
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** ACP usage: `inputTokens` excludes cached input, `outputTokens` includes thinking. */
export function mapAntigravityUsage(usage: Usage | null | undefined): OpenAI.CompletionUsage | undefined {
  if (!usage || !isCount(usage.inputTokens) || !isCount(usage.outputTokens)) return undefined;
  const cached = isCount(usage.cachedReadTokens) ? usage.cachedReadTokens : 0;
  const prompt = usage.inputTokens + cached;
  const completion = usage.outputTokens;
  if (!Number.isSafeInteger(prompt + completion)) return undefined;
  return {
    prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: cached },
    ...(isCount(usage.thoughtTokens) ? { completion_tokens_details: { reasoning_tokens: Math.min(completion, usage.thoughtTokens) } } : {}),
  };
}

/** The raw counters agy reported, for `flujo_antigravity_usage.reported`. */
export function reportedAntigravityCounters(usage: Usage): Record<string, number> {
  const counters: Record<string, number> = {};
  for (const key of ['inputTokens', 'outputTokens', 'cachedReadTokens', 'cachedWriteTokens', 'thoughtTokens', 'totalTokens'] as const) {
    const value = usage[key];
    if (isCount(value)) counters[key] = value;
  }
  return counters;
}

export interface AntigravityTurnOptions {
  lease: AntigravityLease;
  account: boolean;
  /** The step's rounds so far; shared by the sessions of one run. */
  rounds: AntigravityRounds;
  tools: ReadonlyMap<string, BridgeTool['handler']>;
  onText(delta: string): void;
  /** A tool starts: finish the text before it. */
  onToolBoundary(): void;
}

export interface AntigravityTurnOutcome {
  stopReason: StopReason;
  /** Usage of every prompt reply that carried it. */
  usage: Usage[];
  /** False when a prompt ended without the usage it should have carried (a cancel during streaming). */
  usageComplete: boolean;
  /** FLUJO itself cancelled the turn. */
  cancelledByFlujo: boolean;
}

export type SteerResult = 'accepted' | 'rejected' | 'uncertain';

interface PendingPrompt {
  readonly response: Promise<PromptResponse>;
  /** Set for a steering prompt: told when agy took or refused it. */
  steered?: ((result: SteerResult) => void) | undefined;
}

export class AntigravityAcpTurn {
  private readonly queue: PendingPrompt[] = [];
  private readonly seenTools = new Set<string>();
  private readonly classes = new Map<string, AntigravityToolClass>();
  private failureValue: Error | undefined;
  private notice = '';
  private inNotice = false;
  private cancelling = false;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  private abandonedReject: ((error: Error) => void) | undefined;
  private readonly abandoned: Promise<never>;
  private running = false;
  private sent = false;
  private gotAnswer = false;
  /** Usage of every prompt reply so far that carried it, also when the turn then failed. */
  readonly usage: Usage[] = [];

  constructor(private readonly options: AntigravityTurnOptions) {
    this.abandoned = new Promise<never>((_, reject) => { this.abandonedReject = reject; });
    this.abandoned.catch(() => {});
    options.lease.bind({
      update: update => this.onUpdate(update),
      permission: request => this.onPermission(request),
      tools: options.tools,
    }, () => this.cancel());
  }

  get failure(): Error | undefined {
    return this.failureValue;
  }

  /** The AI answered at least once; agy's own notice about a failure is no answer. */
  get answered(): boolean {
    return this.gotAnswer;
  }

  get takesPictures(): boolean {
    return this.options.lease.takesPictures;
  }

  /** A prompt is open and can take steering. */
  get open(): boolean {
    return this.running && this.queue.length > 0 && !this.cancelling && !this.failureValue;
  }

  /** A prompt reached agy: the session no longer holds only what it held when the turn began. */
  get prompted(): boolean {
    return this.sent;
  }

  /** Stop the turn with this error; agy is told to cancel. */
  fail(error: Error): void {
    this.failureValue ??= error;
    this.cancel();
  }

  /** `session/cancel`; if the prompt does not end in time the session is closed, and if needed agy restarted. */
  cancel(): void {
    if (this.cancelling) return;
    this.cancelling = true;
    // A steer waiting for its answer is not taken by a cancelled turn.
    for (const pending of this.queue) {
      const steered = pending.steered;
      pending.steered = undefined;
      steered?.('rejected');
    }
    // Before the first prompt nothing runs in agy; `run` sends nothing.
    if (!this.running) return;
    void this.options.lease.cancel();
    this.graceTimer = setTimeout(() => {
      void this.options.lease.abandon().finally(() => this.abandonedReject?.(this.failureValue ?? antigravityProblem('agy_stopped')));
    }, CANCEL_GRACE_MS);
    this.graceTimer.unref?.();
  }

  private send(text: string, pictures: readonly AntigravityPicture[]): PendingPrompt {
    if (Buffer.byteLength(text) > MAX_PROMPT_BYTES) throw new Error('Antigravity CLI input exceeded its limit.');
    this.sent = true;
    const response = this.options.lease.prompt(text, Infinity, pictures);
    response.catch(() => {});
    return { response };
  }

  /** A second prompt while one runs: agy merges it into the running turn. */
  steer(text: string, steered: (result: SteerResult) => void, pictures: readonly AntigravityPicture[] = []): void {
    const pending: PendingPrompt = { ...this.send(text, pictures), steered };
    // Without a prompt left open, the steer starts the next turn in the session: taken once it is sent.
    if (!this.queue.length) {
      pending.steered = undefined;
      queueMicrotask(() => steered('accepted'));
    }
    this.queue.push(pending);
    pending.response.catch(error => {
      if (!pending.steered) return;
      pending.steered = undefined;
      steered(rpcError(error) ? 'rejected' : 'uncertain');
    });
  }

  /** Send the prompt and wait until the turn's last prompt, steering included, ended. */
  async run(text: string, pictures: readonly AntigravityPicture[] = []): Promise<AntigravityTurnOutcome> {
    if (this.failureValue) throw this.failureValue;
    // Stopped before the prompt went out: agy is never asked.
    if (this.cancelling) return { stopReason: 'cancelled', usage: [], usageComplete: true, cancelledByFlujo: true };
    this.running = true;
    const { usage } = this;
    let usageComplete = true;
    let last: PromptResponse | undefined;
    try {
      this.queue.push(this.send(text, pictures));
      while (this.queue.length) {
        const current = this.queue[0];
        let response: PromptResponse;
        try {
          response = await Promise.race([current.response, this.abandoned]);
        } catch (error) {
          if (this.failureValue) throw this.failureValue;
          throw this.promptFailure(error);
        }
        this.queue.shift();
        const next = this.queue[0];
        if (response.usage) usage.push(response.usage);
        // A steered prompt ends early without usage; the steer's reply carries the whole turn.
        else if (!next) usageComplete = false;
        if (next?.steered && response.stopReason === 'end_turn') {
          const steered = next.steered;
          next.steered = undefined;
          steered('accepted');
        }
        last = response;
        this.inNotice = false;
      }
    } finally {
      clearTimeout(this.graceTimer);
      this.running = false;
      for (const pending of this.queue.splice(0)) {
        const steered = pending.steered;
        pending.steered = undefined;
        steered?.('rejected');
      }
    }
    if (this.failureValue) throw this.failureValue;
    if (this.notice) throw this.signInChecked(antigravityTextProblem(this.notice, this.options.account));
    const stopReason = last?.stopReason ?? 'cancelled';
    if (stopReason === 'refusal') throw new Error('The Antigravity model refused this request.');
    if (stopReason === 'cancelled' && !this.cancelling) throw antigravityProblem('agy_stopped');
    return { stopReason, usage, usageComplete, cancelledByFlujo: this.cancelling };
  }

  private promptFailure(error: unknown): Error {
    return this.signInChecked(requestProblem(error, this.options.account, 'agy_stopped'));
  }

  /** agy said the account is not signed in: its agy authenticates afresh once the person acts. */
  private signInChecked(problem: Error): Error {
    if (isAntigravityProblem(problem) && problem.code === 'sign_in_required') markAntigravitySignInRequired(this.options.lease.profile);
    return problem;
  }

  private noteAnswer(): void {
    this.gotAnswer = true;
    this.options.rounds.answered();
  }

  private onUpdate(update: AgySessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'usage_update':
        if (update.used !== 0) this.noteAnswer();
        return;
      case 'agent_message_chunk': {
        const text = update.content?.type === 'text' ? update.content.text ?? '' : '';
        if (!text) return;
        if (this.inNotice || isAgentNotice(text)) {
          // Upstream failures arrive as answer text; they are never shown as the answer.
          this.inNotice = true;
          this.notice = (this.notice + text).slice(0, MAX_NOTICE_CHARS);
          return;
        }
        if (this.cancelling || this.failureValue) return;
        this.noteAnswer();
        this.options.onText(text);
        return;
      }
      case 'tool_call':
      case 'tool_call_update':
        this.onTool(update);
        return;
      case 'current_mode_update':
        if (update.currentModeId !== 'default') this.fail(antigravityProblem('agy_incompatible'));
        return;
      default:
    }
  }

  private classify(call: { toolCallId?: string; title?: string; name?: string; mcpTarget?: AgyMcpTarget }): AntigravityToolClass {
    const known = call.toolCallId ? this.classes.get(call.toolCallId) : undefined;
    const fresh = call.title === undefined && call.name === undefined && known ? known : classifyAntigravityTool(call, this.options.lease.toolNames);
    const result = known === 'foreign' ? 'foreign' : fresh;
    if (call.toolCallId) this.classes.set(call.toolCallId, result);
    return result;
  }

  private onTool(update: AgySessionUpdate): void {
    const kind = this.classify(update);
    if (kind === 'foreign') {
      this.fail(antigravityProblem('unbound_tool'));
      return;
    }
    if (update.toolCallId && !this.seenTools.has(update.toolCallId)) {
      this.seenTools.add(update.toolCallId);
      if (!this.options.rounds.toolCalled()) {
        this.fail(antigravityRoundsUsedUp());
        return;
      }
    }
    this.options.onToolBoundary();
  }

  private async onPermission(request: AgyPermissionRequest): Promise<RequestPermissionResponse> {
    const kind = this.classify(request.toolCall);
    const option = (wanted: string) => request.options.find(entry => entry.kind === wanted)?.optionId;
    const reject = option('reject_once');
    const refused: RequestPermissionResponse = reject ? { outcome: { outcome: 'selected', optionId: reject } } : { outcome: { outcome: 'cancelled' } };
    // A stopped turn runs no further tool, FLUJO's own included.
    if (kind !== 'foreign' && this.cancelling && !this.failureValue) return refused;
    if (kind !== 'foreign' && !this.failureValue) {
      const allow = option('allow_once');
      if (allow) {
        this.options.onToolBoundary();
        // FLUJO's own approval runs when agy calls the bridge, exactly as for every other model.
        return { outcome: { outcome: 'selected', optionId: allow } };
      }
    }
    this.fail(kind === 'foreign' ? antigravityProblem('unbound_tool') : this.failureValue ?? antigravityProblem('agy_incompatible'));
    return refused;
  }
}
