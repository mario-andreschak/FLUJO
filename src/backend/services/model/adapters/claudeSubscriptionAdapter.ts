import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import { refusalText } from '@/shared/utils/refusalText';
import type { ToolDecision } from '@/shared/types/approval';
import { isConversationDurabilityError } from '@/backend/execution/flow/conversationPublicationError';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { registerToolCall, releaseToolCall } from '@/backend/execution/flow/toolCancelRegistry';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import OpenAI from 'openai';
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
// Type-only imports (erased at compile time, so they don't trigger the ESM
// runtime-load issue that forces the Agent SDK itself to be imported lazily).
import type Anthropic from '@anthropic-ai/sdk';
import type { SDKMessage, SDKPartialAssistantMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { createLogger } from '@/utils/logger';
import { isFlowExecutionAuthorityError, rethrowFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { assertNativeToolPort } from '@/backend/execution/flow/handlers/nativeToolBroker';
import { assertNativeOriginalProcessHost } from '@/backend/execution/flow/handlers/nativeOriginalHost';
import { createClaudeOwnedProcessSpawner } from './claudeOwnedProcess';
import { liveSessionToolIdentities } from '@/backend/execution/flow/handlers/liveToolIdentities';
import { mcpService } from '@/backend/services/mcp';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { collectClaudeAllowance, claudeAllowanceSnapshot, claudeRateLimitSignals } from '@/backend/services/model/allowance/claude';
import { allowanceAccountKey, recordAllowanceSnapshot, recordAllowanceSignal } from '@/backend/services/model/allowance/store';
import { ownerScopeForRun } from '@/backend/services/mcp/ownerScope';
import { getRunResourceSettings } from '@/backend/services/runResources';
import { captureAdapterToolResult } from '@/backend/services/runResources/capture';
import { boundToolResult } from '@/backend/services/runResources/boundToolResult';
import { withBoundedToolText } from '@/backend/services/runResources/toolResultBound';
import { resolveToolResultBound, type StepToolResultLimit } from '@/shared/toolResultLimit';
import { splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { savedToolResult, toolResultModelText } from '@/shared/toolResultModelText';
import {
  resolveInvokedToolUiLink,
  toolCancellationReason,
} from '@/backend/mcpApps/toolUi';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp';
import { FlujoChatMessage } from '@/shared/types/chat';
import {
  DEFAULT_RUN_RESOURCE_SETTINGS,
  type RunResourceSettings,
} from '@/shared/types/runResources';
import { CompletionAdapter, CompletionInput, CompletionResult, ToolResourceMarker, type SteeringDelivery } from './types';
import { callerToolNames, callerToolResultText } from './callerTools';
import { ClaudeCallerToolSteps } from './claudeCallerToolSteps';
import { prepareSteeringWireMessages, steeringSource, steeringTextOfMessages, watchSteering } from './liveSteering';
import {
  extractMediaParts,
  extractNativeMediaParts,
  extractText,
  toAnthropicImageMediaType,
} from './messageUtils';
import { normalizeMessageInput, isMalformedToolCallProse } from './messageNormalization';
import { embedSchemaInDescription, type ToolInputShape } from './jsonSchemaToZod';
import { buildOwnedToolInputShape } from './ownedArchiveSchema';
import { mapSdkUsage, type SdkUsage } from './claudeUsage';
import { ClaudeUsageTracker } from './claudeUsageTracker';
import { RUNTIME_FOLDER_NOTE } from './runtimeFolderNote';
import { claudeCompactionCarryHook, logClaudeCompaction } from './claudeCompactionCarry';
import { claudeSyntheticFrameError } from './claudeSyntheticFrame';
import { hasClaudeSessionTranscript, captureClaudeSessionTranscript, canonicalSessionValue, sessionValueHash, claudeSdkRuntimeIdentity } from './claudeSessionPersistence';
import { ClaudeResultCorrelation } from './claudeResultCorrelation';
import {
  sessionKey,
  acquireClaudeSession,
  computeHistoryHash,
  computePrefixHash,
  findReusableSession,
  recordSession,
  invalidateSession,
} from './claudeSessionStore';
import { prepareClaudeRuntimeEnvironment } from './claudeRuntimeHome';
import { CLAUDE_COMPUTER_LOGIN_ONE_PERSON } from './claudeComputerLogin';
import { mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { createRecordedAt } from './recordedAt';
import { answerOpenToolCalls } from './unknownToolAnswers';
import { assertOwnerCredentialAdapterRoute } from '@/backend/execution/extensions';
import { roundLimit } from '@/shared/types/model/model';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import { traceMark } from '@/backend/execution/flow/turnTrace';
import {
  claimClaudeSpare,
  explainClaudeSpareMiss,
  prepareClaudeSpare,
  releaseClaudeSpare,
  takeClaudeSpare,
  type ClaudeSpareBinding,
  type ClaudeSpareToolHandler,
} from './claudeWarmProcess';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import { propertyOf } from '@/shared/utils/records';

const log = createLogger('backend/services/model/adapters/claudeSubscriptionAdapter');

// Name of the in-process MCP server we expose FLUJO's tools through. The Agent
// SDK prefixes the model-facing tool names as `mcp__<server>__<tool>`.
const SDK_SERVER_NAME = 'flujo';

// How long the loop waits, after a plain handoff, for Claude Code to end the
// run itself (#1414). Its result usually follows the handoff's tool result
// within milliseconds. Past this, the run is stopped as it was before the
// wait, which can cost one extra model turn but never blocks the run.
const HANDOFF_STOP_WAIT_MS = 3_000;
/** A tool call may wait for a person: Claude Code gives it as long as a timer can run. */
const MCP_TOOL_TIMEOUT = String(2 ** 31 - 1);

/** The id of the tool call Claude Code is running, sent along with every call of a tool handler. */
function claudeToolUseId(extra: unknown): unknown {
  return (extra as { _meta?: Record<string, unknown> } | undefined)?._meta?.['claudecode/toolUseId'];
}

/**
 * Iterate the Agent SDK's messages without waiting for its process to exit
 * when the loop stops early. Leaving a `for await` calls the iterator's
 * `return()`, and the SDK's clean-up there waits up to two seconds for Claude
 * Code to exit. This wrapper starts that same clean-up and returns at once.
 */
/**
 * The error of a run Claude Code ended itself. It keeps the service's status,
 * so a used-up plan window (429) reads as a rate limit to fallback policies,
 * with the window's reset as its Retry-After.
 */
function claudeTerminalError(text: string, result: unknown, limitResetsAt: number | undefined): Error {
  const { api_error_status: status, api_error: code } = (result ?? {}) as { api_error_status?: unknown; api_error?: unknown };
  const waitSeconds = limitResetsAt === undefined ? undefined : Math.max(1, Math.ceil(limitResetsAt - Date.now() / 1000));
  return Object.assign(new Error(text), {
    ...(typeof status === 'number' ? { status } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    ...(status === 429 && waitSeconds !== undefined ? { headers: { 'retry-after': String(waitSeconds) } } : {}),
  });
}

function withoutExitWait<T>(source: AsyncIterable<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: () => {
      const iterator = source[Symbol.asyncIterator]();
      return {
        next: () => iterator.next(),
        return: (value?: unknown) => {
          iterator.return?.(value as T)?.catch?.(() => undefined);
          return Promise.resolve({ done: true as const, value: value as T });
        },
      };
    },
  };
}

// Claude Code's built-in tool suite. The Agent SDK advertises these to the model
// BY DEFAULT, independent of which FLUJO tools a node bound — so without explicit
// suppression even a tools-less Process Node is offered Bash/Read/Write/etc., the
// model tries to call them, and `canUseTool` denies each with
// "...is not permitted for this node." (issue #166). We suppress them two ways:
// `options.tools = []` (SDK 0.3.x: "[] disables all built-in tools") AND this
// explicit `disallowedTools` list as drift-proof defence-in-depth, so a future
// SDK default can't silently re-expose one. Names taken from the Claude Code /
// Agent SDK built-in set; harmless if a name isn't present in a given version.
const CLAUDE_BUILTIN_TOOLS = [
  'Bash',
  'BashOutput',
  'KillShell',
  'KillBash',
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookRead',
  'NotebookEdit',
  'Glob',
  'Grep',
  'LS',
  'WebFetch',
  'WebSearch',
  'Task',
  'Agent',
  'TodoWrite',
  'ExitPlanMode',
];

// Keep tool names under Anthropic's 128-char limit with room for the
// `mcp__flujo__` prefix the SDK adds.
const MAX_TOOL_NAME_LEN = 110;

// Claude Code otherwise persists MCP results after roughly 10k tokens (~50 KB)
// and gives the model a private runtime path that FLUJO's read_resource cannot
// resolve. FLUJO owns this boundary via boundToolResult. Raise the SDK valve to
// at least FLUJO's effective BYTE limit for this model (#1226: the user's limit
// when the switch is on, the context-window safety ceiling when it is off):
// content below it remains inline, while content above it is replaced by FLUJO
// with a registered URI. A byte can tokenize to at most one byte-level token,
// so using the byte count as a token count is deliberately conservative.
const MIN_CLAUDE_MCP_OUTPUT_TOKENS = 64 * 1024;

function claudeMcpOutputTokens(settings: RunResourceSettings | undefined, contextWindow?: number, step?: StepToolResultLimit): number {
  const { maxBytes } = resolveToolResultBound(settings ?? DEFAULT_RUN_RESOURCE_SETTINGS, contextWindow, step);
  return Math.max(MIN_CLAUDE_MCP_OUTPUT_TOKENS, Math.ceil(maxBytes));
}

// Compatibility export for callers that use the Claude-specific historical name.
export const isMalformedClaudeToolCallProse = isMalformedToolCallProse;

function sanitizeName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Build a readable, collision-free `<server>__<tool>` name for a tool exposed to
 * Claude. Unlike FLUJO's hashed model-facing names, this is human-readable in the
 * conversation; the handler closes over the real (server, tool), so the name only
 * has to be unique and charset/length-safe — not decodable.
 */
function buildReadableName(server: string, tool: string, used: Set<string>): string {
  let base = `${sanitizeName(server)}__${sanitizeName(tool)}`;
  if (base.length > MAX_TOOL_NAME_LEN) base = base.slice(0, MAX_TOOL_NAME_LEN);
  let name = base;
  let i = 2;
  while (used.has(name)) {
    const suffix = `_${i++}`;
    name = base.slice(0, MAX_TOOL_NAME_LEN - suffix.length) + suffix;
  }
  used.add(name);
  return name;
}

/**
 * Flatten FLUJO's OpenAI-format messages into the Agent SDK's structured input:
 * a hoisted `systemPrompt` plus the content for a single streamed user message.
 * System messages are hoisted; the remaining user/assistant turns are rendered
 * into one text block (the SDK is driven with a single user message, so prior
 * assistant turns are replayed as text rather than as distinct turns). Images
 * from user turns become image content blocks so a vision-capable Claude can
 * see them.
 *
 * PRIOR TOOL EXCHANGES ARE RENDERED AS TEXT (issue #160). The SDK's single-
 * user-message channel has no way to replay prior `tool_use`/`tool_result` as
 * NATIVE turns (that needs an SDK session `resume`, tracked as #154, and even
 * then only within the same node). Dropping them entirely — as this adapter
 * used to — silently violated `full-history`'s documented contract: a
 * downstream node reading the whole conversation saw only assistant PROSE and
 * none of a predecessor node's tool calls or their results, so its model
 * re-enacted the work from scratch. We now serialise each prior assistant
 * tool-call turn and each `tool` result into the flattened transcript (with
 * size caps) so the model actually sees the evidence its predecessor gathered.
 * This is scoped to PRIOR/SETTLED turns only — the SDK owns the current node's
 * OWN live tool loop and always sees its full params/results (this function is
 * only ever handed history that precedes that live loop).
 *
 * INERT-RECORD FRAMING (issue #296). A tool-bearing history is wrapped in a
 * `<conversation_history>` envelope carrying HISTORY_PREAMBLE, and its entries
 * are separated by `===`. Prior actions render as `[prior action] <name>` /
 * `arguments: …` / `[prior action result] <name>` rather than the former
 * `Assistant [tool call] <name>(<args>)` call-expression form: that form was a
 * few-shot demonstration of "act by writing an action line", and models followed
 * it — emitting the notation as prose instead of invoking, which the CLI then
 * failed to parse. See the constants above for the full failure chain.
 *
 * When there are no tool exchanges the tool-rendering branches are never taken
 * and no envelope is added, and when there are also no images the content is a
 * plain string — byte-for-byte the prompt the old flat-string path produced — so
 * ordinary text/image runs are unchanged (preserving the #89/#87 prefix-cache
 * stability); only histories that carry tool exchanges change.
 *
 * QUADRATIC RE-SEND (#87) and its fix (#154): by DEFAULT every node call spawns
 * a fresh `query()` (a new `claude` subprocess, no `resume`) and re-sends the
 * ENTIRE prior conversation flattened here. Only `systemPrompt` + tool defs form
 * a cacheable prefix; the conversation body is re-tokenized each turn, so
 * cumulative input grows ~O(n^2) with conversation length. The reporting side of
 * this was fixed by surfacing cache RE-READ tokens separately (see claudeUsage
 * .ts) so warmed-cache reads stop inflating the headline.
 *
 * #154 STATUS: the efficiency fix — reuse the SDK session per `(conversationId,
 * nodeId)` via `resume` and send only the per-turn delta — is IMPLEMENTED and
 * on for every full-history node (`CompletionInput.sessionResume`, #1449). When a
 * reusable session exists, `createCompletion` resumes that session (so its prior
 * turns are loaded natively) and this function is called only over the DELTA
 * messages. This flatten path over the whole history remains the always-correct
 * fallback whenever a session can't be reused (prefix change, history
 * divergence, error, handoff, or a scoped wire view).
 */
export function buildUserMessage(
  messages: OpenAI.ChatCompletionMessageParam[],
  resourceMarkers?: Map<string, ToolResourceMarker>,
): {
  systemPrompt?: string;
  content: string | Anthropic.ContentBlockParam[];
} {
  const normalized = normalizeMessageInput(messages, resourceMarkers);
  const documents = messages.flatMap(message => {
    if (message.role !== 'user') return [];
    return extractMediaParts(message.content).filter(
      item => item.type === 'file' && item.mimeType === 'application/pdf',
    );
  });

  if (normalized.images.length === 0 && documents.length === 0) {
    return { systemPrompt: normalized.systemPrompt, content: normalized.text };
  }

  const blocks: Anthropic.ContentBlockParam[] = [];
  if (normalized.text) blocks.push({ type: 'text', text: normalized.text });
  for (const image of normalized.images) {
    if (image.base64) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: toAnthropicImageMediaType(image.mimeType),
          data: image.base64,
        },
      });
    } else {
      blocks.push({ type: 'image', source: { type: 'url', url: image.url } });
    }
  }
  for (const document of documents) {
    if (document.data) {
      blocks.push({
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: document.data,
        },
      } as Anthropic.ContentBlockParam);
    } else if (document.url) {
      blocks.push({
        type: 'document',
        source: { type: 'url', url: document.url },
      } as Anthropic.ContentBlockParam);
    }
  }
  return { systemPrompt: normalized.systemPrompt, content: blocks };
}

function buildClaudeSteeringContent(
  messages: OpenAI.ChatCompletionMessageParam[],
  resourceMarkers?: Map<string, ToolResourceMarker>,
): string | Anthropic.ContentBlockParam[] {
  const built = buildUserMessage(messages, resourceMarkers);
  if (typeof built.content === 'string') return steeringTextOfMessages(messages);
  const plainText = steeringTextOfMessages(messages);
  const mediaBlocks = built.content.filter(block => block.type !== 'text');
  if (mediaBlocks.length === 0) return plainText;
  return plainText ? [{ type: 'text', text: plainText }, ...mediaBlocks] : mediaBlocks;
}

/** Count only system messages at the start of the conversation array. */
function countLeadingSystemMessages(messages: readonly OpenAI.ChatCompletionMessageParam[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'system') break;
    count++;
  }
  return count;
}

interface ToolInteraction {
  id: string;
  name: string;
  argsJson: string;
  resultContent: string;
  ui?: ToolUi;
}

type ToolUi = NonNullable<FlujoChatMessage['ui']>;
type TranscriptMessage = OpenAI.ChatCompletionMessageParam & {
  ui?: ToolUi;
  media?: import('@/shared/types/model/media').ModelMediaPart[];
};

/**
 * Claude Subscription adapter — drives a Claude Pro/Max subscription through the
 * Claude Agent SDK (which wraps the `claude` CLI). Authentication is the OAuth
 * token from `claude setup-token`, supplied per-call via the subprocess `env`
 * (CLAUDE_CODE_OAUTH_TOKEN). A model without a token uses the computer's own
 * `claude` login instead (see `prepareClaudeRuntimeEnvironment`).
 *
 * Tool calling is agentic. FLUJO's tools are re-exposed to the SDK as an
 * in-process MCP server whose handlers dispatch to `mcpService` — so every tool
 * call executes AND is observed inside FLUJO. Because the calls route through our
 * own handlers, we capture each call + result there (structured) rather than
 * parsing the SDK's streamed messages. Each captured assistant/tool message is
 * BOTH streamed live (via `onTranscriptMessage`, so the UI sees tool calls as
 * they happen instead of an hour later) AND collected into the returned
 * `transcript` for persistence. Handoff tools are exposed too: invoking one
 * records the handoff and ends the run, surfacing EVERY handoff call of the
 * routing turn as a tool_call so FLUJO's edge routing fires — repeated calls to
 * a spawnable sub-agent become parallel briefed lanes (issue #156).
 * FLUJO's approval decides every tool call: `canUseTool` asks for it and each
 * tool handler checks it again; `maxTurns` bounds the loop.
 *
 * Input is delivered through the SDK's streaming-input channel (an
 * `AsyncIterable<SDKUserMessage>`) rather than a flat string prompt, so a
 * multimodal user turn can carry image content blocks alongside its text.
 */
export class ClaudeSubscriptionAdapter implements CompletionAdapter {
  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const key = input.sessionResume && !input.nativeToolPort && !input.executionExtensionContext && input.conversationId && input.nodeId ? sessionKey(input.conversationId, input.nodeId) : undefined;
    const release = key ? await acquireClaudeSession(key, input.signal) : undefined;
    try { return await this.createSerializedCompletion(input); }
    catch (error) { if (key) await invalidateSession(key); throw error; }
    finally { await release?.(); }
  }

  private async createSerializedCompletion({
    model,
    apiKey,
    messages,
    sessionHistoryMessages,
    ephemeralTailCount: rawEphemeralTailCount,
    tools,
    toolNameMap,
    localToolExecutors,
    shouldEndAgenticTurn,
    maxTurns,
    requestToolApproval,
    onTranscriptMessage,
    consumeSteeringMessages,
    steering,
    onModelDelta,
    onToolProgress,
    signal,
    beforeToolDispatch,
    afterToolDispatch,
    executionExtensionContext,
    authorizePersonaCoreMcp,
    conversationId,
    runId,
    nodeId,
    runResourceMarkers,
    toolResults,
    sessionResume,
    systemPromptPolicy = 'stable',
    onSessionEvent,
    onSdkRequest,
    onSdkRequestResult,
    onNativeSdkLive,
    onNativeSdkFinished,
    nativeToolPort,
    nativeOriginalProcessHost,
    clientToolRelay,
    commitDurableMutation,
    // Note: `maxTokens` is intentionally NOT destructured/applied here — and
    // neither is `temperature`. This is an agentic adapter: unlike the
    // request/response adapters (OpenAI/Anthropic/Gemini) that issue a single
    // API call and can pass max_tokens/temperature per request, the Claude
    // Agent SDK's query() loop owns sampling and output length internally, so an
    // output-token cap has no single request to attach to. Only `maxTurns` (the
    // agentic iteration bound) is honoured here. A hard `maxTokens` cap would
    // require SDK-managed sampling-control support that does not exist today; if
    // that is ever desired, revisit this seam (issues #173 and #191).
  }: CompletionInput): Promise<CompletionResult> {
    assertOwnerCredentialAdapterRoute(model, 'claude-cli');
    const callerNames = nativeToolPort ? new Set<string>() : callerToolNames({ tools, toolNameMap, localToolExecutors, clientToolRelay });
    const callerSteps = new ClaudeCallerToolSteps(SDK_SERVER_NAME, callerNames, clientToolRelay);
    if (nativeOriginalProcessHost) {
      assertNativeOriginalProcessHost(nativeOriginalProcessHost);
      if (!nativeToolPort) throw new Error('Native Original process requires its owned broker.');
    }
    if (nativeToolPort) {
      assertNativeToolPort(nativeToolPort);
      if (!onSdkRequest || !onSdkRequestResult) throw new Error('Native Claude broker requires a durable SDK dispatch receipt.');
      if (executionExtensionContext || toolNameMap || localToolExecutors || requestToolApproval || sessionResume
        || steering || consumeSteeringMessages) {
        throw new Error('Native Claude broker cannot use host tool facilities, steering or session resume.');
      }
    }
    // Lazy-load the Agent SDK: it ships as ESM, so importing it at module scope
    // would break the (CommonJS) Jest transform for every module that merely
    // references the adapter factory.
    const { query, createSdkMcpServer, tool, prewarm } = await import('@anthropic-ai/claude-agent-sdk');
    // Without a token from `claude setup-token` the model uses the computer's
    // own `claude` login, which belongs to one person.
    const computerLogin = !apiKey;
    if (computerLogin && !(await mayUseComputerSignIn())) throw new Error(CLAUDE_COMPUTER_LOGIN_ONE_PERSON);
    const runtime = await prepareClaudeRuntimeEnvironment({ computerLogin });
    const accountIdentity = apiKey || `computer-login:${runtime.env.CLAUDE_SECURESTORAGE_CONFIG_DIR}`;
    const runtimeIdentity = await claudeSdkRuntimeIdentity();
    let runResourceSettings: RunResourceSettings | undefined;
    if (conversationId && !nativeToolPort) {
      try {
        runResourceSettings = await getRunResourceSettings();
      } catch (error) {
        log.warn('Could not load run-resource settings before Claude tool setup; using defaults', error);
        runResourceSettings = DEFAULT_RUN_RESOURCE_SETTINGS;
      }
    }

    // Render only instructions before deciding reuse. An eligible resume must
    // not allocate a discarded flatten of all prior tools, prose and media.
    const instructions = buildUserMessage(messages.filter(message => message.role === 'system'), runResourceMarkers).systemPrompt;
    const systemPrompt = [instructions, RUNTIME_FOLDER_NOTE].filter(Boolean).join('\n\n');

    // #154 session tracking. When the caller identifies the conversation+node,
    // key a reusable Agent SDK session on a hash of the reusable prefix
    // (systemPrompt + tool set). We capture the SDK `session_id` below and, once
    // the run succeeds, record it (watermarked by the total message count the
    // session now reflects) so a later turn of the SAME single-node Flow can
    // `resume` instead of re-flattening the whole history. `findReusableSession`
    // surfaces whether reuse is possible this turn — used both as the Phase-0
    // measurement signal AND, when `sessionResume` is on, to actually resume.
    const ephemeralTailCount = Math.min(messages.length, Math.max(0, Math.floor(rawEphemeralTailCount ?? 0)));
    const durableMessages = ephemeralTailCount > 0 ? messages.slice(0, -ephemeralTailCount) : messages;
    const ephemeralTail = ephemeralTailCount > 0 ? messages.slice(-ephemeralTailCount) : [];
    const historyMessages = sessionHistoryMessages ?? durableMessages;
    const leadingSystemMessageCount = countLeadingSystemMessages(historyMessages);
    const sessionTracking =
      sessionResume && !nativeToolPort && !executionExtensionContext && conversationId && nodeId
        ? {
            key: sessionKey(conversationId, nodeId),
            prefixHash: computePrefixHash(
              systemPrompt,
              tools ?? [],
              { systemPromptPolicy, snapshot: systemPromptPolicy !== 'per-turn', model: model.name,
                effort: model.reasoningEffort, maxTurns: roundLimit(maxTurns),
                toolBindings: toolNameMap, exposedToolOrder: (tools ?? []).map(tool => tool.type === 'function' ? tool.function.name : tool.type),
                localExecutors: Object.entries(localToolExecutors ?? {}).map(([name, executor]) => [name, executor.toString()]),
                // Allowance groups use a process-random HMAC and cannot bind a
                // durable session. Only the enclosing private prefix digest is
                // saved; credential changes must still invalidate reuse.
                account: sessionValueHash({ scope: 'claude-session-account-v1', credential: accountIdentity }),
                runtimeIdentity, semantics: 'claude-lifecycle-v3-durable-account' },
            ),
          }
        : undefined;
    let capturedSessionId: string | undefined;

    // Decide the send path (#154). When session reuse is enabled AND a reusable
    // session exists for this (conversation, node) with a matching prefix and a
    // non-shrunk history, RESUME it and send only the messages appended since
    // the session's watermark (`seenMessageCount`) — the SDK already holds every
    // prior turn NATIVELY, so re-sending them would duplicate context. Otherwise
    // fall back to the full flatten (the always-correct path). The systemPrompt
    // uses an explicit snapshot policy: stable prompts are recorded, while
    // per-turn prompts render at the next serialized invocation boundary.
    // Recorded-session migrations always start fresh under the v2 fingerprint.
    let resumeSessionId: string | undefined;
    let resumeCheckpoint: import('./claudeUsageTracker').ClaudeUsageCheckpoint | undefined;
    // The request record says why a turn resumed or started a new session.
    let resumeReason = !sessionResume ? 'resume-disabled' : sessionTracking ? 'no-compatible-checkpoint' : 'not-a-resumable-request';
    let reusableSessionAvailable = false;
    let userContent: string | Anthropic.ContentBlockParam[] = '';
    if (sessionResume && sessionTracking) {
      const reusable = historyMessages.length === durableMessages.length
        ? await findReusableSession(
            sessionTracking.key,
            sessionTracking.prefixHash,
            historyMessages,
            leadingSystemMessageCount,
            reason => { resumeReason = reason; },
          )
        : undefined;
      // Only resume when there are genuinely new messages beyond the watermark;
      // an empty delta would mean "nothing new to say" (degenerate) — fall back
      // to the full flatten rather than send an empty turn.
      if (reusable && (!reusable.usageCheckpoint || !reusable.transcriptCheckpoint)) resumeReason = 'outdated-record';
      else if (reusable && durableMessages.length <= reusable.seenMessageCount) resumeReason = 'no-new-messages';
      else if (reusable && !await hasClaudeSessionTranscript(runtime.home, reusable.sessionId, reusable.transcriptCheckpoint!)) {
        resumeReason = 'transcript-missing-or-changed';
      } else if (reusable) {
        reusableSessionAvailable = true;
        const delta = buildUserMessage([...durableMessages.slice(reusable.seenMessageCount), ...ephemeralTail], runResourceMarkers);
        // `content` is a string OR a content-block array; both expose `.length`,
        // so a non-empty delta means there is genuinely something new to send.
        if (delta.content.length === 0) resumeReason = 'no-new-messages';
        else {
          resumeSessionId = reusable.sessionId;
          resumeCheckpoint = reusable.usageCheckpoint;
          resumeReason = 'compatible-history-and-transcript';
          userContent = delta.content;
          log.debug('Claude subscription resuming session (#154)', {
            key: sessionTracking.key,
            resumeSessionId,
            seenMessageCount: reusable.seenMessageCount,
            deltaMessages: durableMessages.length - reusable.seenMessageCount,
          });
        }
      }
    }
    if (!resumeSessionId) userContent = buildUserMessage(messages, runResourceMarkers).content;
    // Remove the old checkpoint before mutating an SDK transcript. A backend
    // crash during this invocation must start fresh, never replay a partially
    // consumed delta against the previous successful watermark.
    if (sessionTracking) await invalidateSession(sessionTracking.key);

    const usedNames = new Set<string>();
    const mcpToolUiByReadableName = new Map<string, {
      serverName: string;
      toolName: string;
      functionName: string;
      advertisedUri?: string;
      presetArgs?: Record<string, unknown>;
      context?: import('@/backend/execution/flow/types').ToolReferenceContext;
    }>();
    // Spawn-with-brief (issue #156): a routing model may call handoff tools
    // SEVERAL times — in one turn (parallel tool_use blocks) or one per turn,
    // which is how models under the SDK's agentic loop usually work. Collect
    // them ALL (in call order) instead of only the first; the message loop ends
    // the run when the model produces a turn WITHOUT another handoff call (or
    // the SDK loop ends), so a model can keep queueing spawn lanes.
    const handoffCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
    // Set when a PLAIN (non-spawnable) handoff tool fires: the run ends right
    // after the turn that called it, with no extra model turn. Spawnable
    // targets instead end when the model stops calling.
    let endSpawning = false;
    // Tool-use ids of the plain handoffs that ran. The PostToolBatch hook tells
    // Claude Code to stop after the turn that called one, so it never asks the
    // model for another turn once the handoff has answered (#1414).
    const plainHandoffUseIds = new Set<string>();
    let toolScopeClosed = false;
    const abortController = new AbortController();
    let endedByCaller = false;
    const withoutCredential = (text: string): string => apiKey ? text.split(apiKey).join('[credential redacted]') : text;
    const endedToolResult = (): CallToolResult => ({
      content: [{ type: 'text', text: 'This agentic turn has ended; no further tools may run.' }],
      isError: true,
    });
    // Chain the caller's cancellation signal (Stop button) onto the controller
    // that owns the whole agentic loop — this is the largest otherwise
    // un-interruptible window (the SDK can run tools/turns for a long time).
    // A handoff abort is intentional and handled separately (handoffCalls set).
    // Stopping a running turn asks Claude Code to end it first. Aborting or
    // closing its input alone makes it answer the open tool call or approval
    // itself and ask the model once more: a turn the subscription pays for and
    // nobody reads (#1092, measured with the bundled Claude Code).
    let interruptClaudeTurn: (() => void) | undefined;
    const stopClaude = (): void => {
      if (!abortController.signal.aborted) interruptClaudeTurn?.();
      abortController.abort();
    };
    const onExternalAbort = () => stopClaude();
    if (signal?.aborted) {
      abortController.abort();
    } else {
      signal?.addEventListener('abort', onExternalAbort, { once: true });
    }

    // The conversation messages produced by this run, in order. Each is given a
    // stable id and streamed live as it is recorded; the same array is returned
    // as the transcript so the caller can persist (and re-emit) them with
    // matching ids. Each keeps the time it was recorded, still in order.
    const transcript: FlujoChatMessage[] = [];
    // Set when Claude Code's own compaction left FLUJO records out (#1091).
    let sessionReusable = true;
    const nextMessageTime = createRecordedAt();
    const recordMessage = (msg: TranscriptMessage, id = `m_${uuidv4()}`): void => {
      const full = { ...msg, id, timestamp: nextMessageTime() } as FlujoChatMessage;
      transcript.push(full);
      onTranscriptMessage?.(full);
    };
    const recordSteeringMessage = (message: FlujoChatMessage): void => {
      // Keep the route-supplied id/timestamp so the canonical message reconciles
      // the optimistic chat bubble instead of creating a duplicate.
      transcript.push(message);
      onTranscriptMessage?.(message);
    };
    const cancelScope = conversationId ?? runId;
    const perCallControllers = new Map<string, AbortController>();
    const ensureToolCallCancel = (id: string): AbortController | undefined => {
      if (!cancelScope) return undefined;
      let controller = perCallControllers.get(id);
      if (!controller) {
        controller = registerToolCall(cancelScope, id);
        perCallControllers.set(id, controller);
      }
      return controller;
    };
    const clearToolCallCancel = (id: string): void => {
      if (!perCallControllers.delete(id) || !cancelScope) return;
      releaseToolCall(cancelScope, id);
    };
    const clearAllToolCallCancels = (): void => {
      for (const id of [...perCallControllers.keys()]) clearToolCallCancel(id);
    };
    const unansweredTools = new Set<string>();
    const recordToolCall = (
      ti: Pick<ToolInteraction, 'id' | 'name' | 'argsJson'>,
      messageId?: string,
    ): void => {
      ensureToolCallCancel(ti.id);
      unansweredTools.add(ti.id);
      recordMessage({
        role: 'assistant',
        content: '',
        tool_calls: [{ id: ti.id, type: 'function', function: { name: ti.name, arguments: ti.argsJson } }],
      }, messageId);
    };
    const recordToolResult = (ti: Pick<ToolInteraction, 'id' | 'resultContent' | 'ui'> & { failed: boolean; media?: import('@/shared/types/model/media').ModelMediaPart[] }): void => {
      clearToolCallCancel(ti.id);
      if (!unansweredTools.delete(ti.id)) return;
      recordMessage({
        role: 'tool',
        tool_call_id: ti.id,
        content: ti.resultContent,
        ...(ti.failed ? { toolFailed: true } : {}),
        ...(ti.media?.length ? { media: ti.media } : {}),
        ...(ti.ui ? { ui: ti.ui } : {}),
      });
    };
    // canUseTool sees the SDK's stable tool-use id before the in-process handler
    // starts. Record the call there, then let the handler append only its result.
    const pendingToolCalls = new Map<string, { name: string; argsJson: string }>();
    const recordedToolCallIds = new Set<string>();
    const nativePermissionBindings = new Map<string, { name: string; argsJson: string }>();
    const recordedNativeToolResults = new Set<string>();
    const partialToolMessageIds = new Map<string, string>();
    // Claude Code's schema check may drop or fill in arguments before a handler
    // runs, so the call is found by its id. Equal arguments decide only when
    // that id is missing or unknown.
    const takeToolCall = (name: string, args: Record<string, unknown>, extra: unknown): string => {
      const sentId = claudeToolUseId(extra);
      const argsJson = canonicalSessionValue(args);
      const pending = [...pendingToolCalls].filter(([, call]) => call.name === name);
      const sent = pending.filter(([id]) => id === sentId);
      const matches = sent.length ? sent : pending.filter(([, call]) => call.argsJson === argsJson);
      if (!matches.length || (nativeToolPort && matches.length > 1)) {
        throw new Error('Claude tool call has a missing or ambiguous FLUJO authority binding.');
      }
      const [callId] = matches[0];
      pendingToolCalls.delete(callId);
      return callId;
    };
    // FLUJO's decision is the only approval gate. canUseTool normally asks for
    // it first; a handler the SDK starts without asking (a permission mode, an
    // allow rule or a saved consent resolved the call) asks here before
    // anything runs, so no SDK default can skip the person.
    const approvalDecisions = new Map<string, Promise<ToolDecision>>();
    const recordedDenials = new Set<string>();
    let toolAuthorityFailure: unknown;
    const decidedByFlujo = async (callId: string, name: string, offeredAs: string, args: Record<string, unknown>): Promise<ToolDecision> => {
      if (!requestToolApproval) return { approved: true };
      try {
        let decision = approvalDecisions.get(callId);
        if (!decision) {
          decision = requestToolApproval({ id: callId, name, offeredAs, args });
          approvalDecisions.set(callId, decision);
        }
        return await decision;
      } catch (error) {
        // The SDK turns a handler error into an ordinary tool error and goes
        // on. A failed approval service must end the invocation instead.
        if (!abortController.signal.aborted) {
          toolAuthorityFailure ??= error;
          stopClaude();
        }
        throw error;
      }
    };
    const deniedByFlujo = (callId: string, name: string, args: Record<string, unknown>, rejectionText: string, ui?: ToolUi): CallToolResult => {
      if (!recordedDenials.has(callId)) {
        recordedDenials.add(callId);
        if (!recordedToolCallIds.has(callId)) {
          recordToolCall({ id: callId, name, argsJson: canonicalSessionValue(args) });
          recordedToolCallIds.add(callId);
        }
        recordToolResult({ id: callId, resultContent: rejectionText, failed: true, ...(ui ? { ui } : {}) });
      }
      return { content: [{ type: 'text', text: rejectionText }], isError: true };
    };
    const hostTool = (name: string, description: string, shape: ToolInputShape['shape'],
      run: (args: Record<string, unknown>, callId: string, signal: AbortSignal) => Promise<CallToolResult>) =>
      tool(name, description, shape, async (args: Record<string, unknown>, extra: unknown): Promise<CallToolResult> => {
        if (toolScopeClosed || shouldEndAgenticTurn?.()) return endedToolResult();
        try {
          const programSignal = (extra as { signal?: AbortSignal } | undefined)?.signal;
          return await run(args ?? {}, takeToolCall(name, args ?? {}, extra),
            programSignal ? AbortSignal.any([abortController.signal, programSignal]) : abortController.signal);
        } catch (error) {
          // The SDK turns a handler error into an ordinary tool error and goes
          // on. A run that lost its authority must end instead.
          if (isFlowExecutionAuthorityError(error)) {
            toolAuthorityFailure ??= error;
            stopClaude();
          }
          throw error;
        }
      });
    // Claude Code answers a call itself when its arguments do not fit the
    // tool's schema or the handler failed; that answer exists only in its frame.
    const recordAnswersByClaude = (message: SDKMessage): void => {
      const content = message.type === 'user' && !message.parent_tool_use_id ? message.message?.content : undefined;
      for (const block of Array.isArray(content) ? content : []) {
        if (block.type !== 'tool_result' || !unansweredTools.has(block.tool_use_id)) continue;
        pendingToolCalls.delete(block.tool_use_id);
        clientToolRelay?.withdraw?.(block.tool_use_id);
        recordToolResult({
          id: block.tool_use_id,
          resultContent: withoutCredential(extractText(block.content as Parameters<typeof extractText>[0])) || 'Tool call failed.',
          failed: block.is_error === true,
        });
      }
    };

    // Build the in-process MCP server from the node's tools. MCP tools dispatch to
    // mcpService; handoff tools record the handoff and abort; caller-defined local
    // tools (e.g. the flow generator's marketplace search/install) dispatch to the
    // executor supplied via localToolExecutors. Every other tool belongs to
    // whoever asked and goes to them through clientToolRelay.
    const hostToolShapes: Array<{ name: string; properties: Readonly<Record<string, unknown>> }> = [];
    const nativeToolShapes: Array<{ name: string; properties: Readonly<Record<string, unknown>> }> = [];
    const toolIdentities = liveSessionToolIdentities(toolNameMap, executionExtensionContext ? 'protected' : { conversationId, signal: abortController.signal });
    const sdkTools = (nativeToolPort ? [] : tools ?? [])
      .filter(t => t.type === 'function')
      .map(t => {
        const fnName = t.function.name;
        const handoff = isHandoffToolName(fnName);
        const decoded = toolNameMap?.[fnName];
        const localExec = localToolExecutors?.[fnName];

        // Build the Zod raw shape and, when a composed/ref schema couldn't be
        // faithfully translated, surface the original JSON Schema in the
        // description so the model still sees the real contract (issue #232).
        const { shape: schemaShape, fallbackSchema, archiveShape } = buildOwnedToolInputShape(t.function.parameters);
        hostToolShapes.push({ name: fnName, properties: archiveShape });
        const description = embedSchemaInDescription(t.function.description ?? '', fallbackSchema);

        if (callerNames.has(fnName)) {
          // The caller runs this tool under its own approvals; FLUJO hands the
          // call over and waits for the result in this same live turn.
          return hostTool(fnName, description, schemaShape, async (args, callId) => {
            await callerSteps.stepAnnounced(callId, abortController.signal);
            abortController.signal.throwIfAborted();
            const result = await clientToolRelay!.call(
              { name: fnName, arguments: JSON.stringify(args ?? {}), providerCallId: callId }, abortController.signal);
            abortController.signal.throwIfAborted();
            if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
            recordToolResult({ id: callId, resultContent: callerToolResultText(result), failed: result.isError === true });
            return result;
          });
        }

        if (handoff) {
          // A spawnable sub-agent's handoff tool carries a `task` param (issue
          // #156); a plain handoff tool is parameter-less. The two end the run
          // differently (see below).
          const spawnable = !!(
            (t.function.parameters as { properties?: Record<string, unknown> } | undefined)?.properties?.task
          );
          // Keep the exact name so FLUJO's `handoff_to_<nodeId>` routing matches.
          return hostTool(fnName, description, schemaShape, async (args, callId) => {
            // Spawn-with-brief (issue #156): EVERY handoff call counts — a model
            // splitting work calls the same spawn tool once per brief, and
            // dropping the extras silently discarded its work.
            const toolStartedAt = Date.now();
            const { approved, said } = await decidedByFlujo(callId, fnName, fnName, args ?? {});
            if (!approved) return deniedByFlujo(callId, fnName, args ?? {}, refusalText(said));
            abortController.signal.throwIfAborted();
            await beforeToolDispatch?.();
            abortController.signal.throwIfAborted();
            handoffCalls.push({ id: callId, name: fnName, args: args ?? {} });
            if (runId) {
              recordStatisticsEvent(createStatisticsEvent({
                type: 'tool.invocation',
                runId,
                node: nodeId ? { id: nodeId } : undefined,
                tool: { id: fnName, name: fnName, kind: 'handoff' },
                outcome: 'completed',
                durationMs: Math.max(0, Date.now() - toolStartedAt),
              }));
            }
            log.debug('Claude subscription requested handoff', { tool: fnName, callIndex: handoffCalls.length, spawnable });
            // Do NOT abort here. Aborting inside the tool handler tears down the
            // SDK control stream mid-permission-round-trip and surfaces the
            // benign "permission stream closed" error. Instead record the call
            // and return cleanly; the message loop ends the run at the right
            // moment (see the for-await checks). For a SPAWNABLE target the
            // result text invites further calls, so a model that works one tool
            // call per turn can still queue several parallel workers; a plain
            // handoff ends Claude Code's work through the PostToolBatch hook.
            if (!spawnable) {
              endSpawning = true;
              plainHandoffUseIds.add(callId);
              return { content: [{ type: 'text', text: 'Handing off.' }] };
            }
            return {
              content: [{
                type: 'text',
                text: 'Worker spawned for this task. Call this tool again right now to spawn another parallel worker (one call per task). When you stop calling it, all spawned workers run concurrently and their merged results come back.',
              }],
            };
          });
        }

        if (localExec) {
          // Caller-executed virtual tool: run the supplied executor in-loop and
          // hand its JSON result back to the SDK. Keep the exact name — these
          // names are already OpenAI-safe and the caller keys executors by them.
          return hostTool(fnName, description, schemaShape, async (args, callId, signal) => {
            log.debug('Claude subscription local tool call', { tool: fnName });
            const { approved, said } = await decidedByFlujo(callId, fnName, fnName, args ?? {});
            if (!approved) return deniedByFlujo(callId, fnName, args ?? {}, refusalText(said));
            const toolStartedAt = Date.now();
            let resultContent: string;
            let localMedia: CallToolResult['content'] = [];
            let isError = false;
            let failed = false;
            const perCallController = ensureToolCallCancel(callId);
            const localSignal = perCallController && signal
              ? AbortSignal.any([signal, perCallController.signal])
              : (perCallController?.signal ?? signal);
            try {
              abortController.signal.throwIfAborted();
              await beforeToolDispatch?.(callId);
              abortController.signal.throwIfAborted();
              const split = splitToolResultMedia(await localExec(args ?? {}, { signal: localSignal, toolCallId: callId }) as CallToolResult);
              localMedia = split.mediaItems;
              failed = split.textResult?.isError === true;
              resultContent = savedToolResult(split.textResult);
              await afterToolDispatch?.();
              abortController.signal.throwIfAborted();
              if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
            } catch (err) {
              rethrowFlowExecutionAuthorityError(err);
              resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
              isError = true;
              failed = true;
            } finally {
              clearToolCallCancel(callId);
            }
            abortController.signal.throwIfAborted();
            if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
            recordToolResult({
              id: callId,
              resultContent,
              failed,
              media: extractNativeMediaParts(localMedia),
            });
            if (runId) {
              recordStatisticsEvent(createStatisticsEvent({
                type: 'tool.invocation',
                runId,
                node: nodeId ? { id: nodeId } : undefined,
                tool: { id: fnName, name: fnName, kind: 'synthetic' },
                outcome: isError ? 'error' : 'completed',
                durationMs: Math.max(0, Date.now() - toolStartedAt),
                errorClass: isError ? classifyStatisticsError({ type: 'tool' }) : undefined,
              }));
            }
            return isError
              ? { content: [{ type: 'text', text: resultContent }], isError: true }
              : { content: [{ type: 'text', text: toolResultModelText(resultContent) }, ...localMedia] };
          });
        }

        const {
          server,
          tool: originalTool,
          timeout,
          nodeId: callerNodeId,
          uiResourceUri,
          presetArgs,
          context,
        } = decoded!;
        const readableName = buildReadableName(server, originalTool, usedNames);
        mcpToolUiByReadableName.set(readableName, {
          serverName: server,
          toolName: originalTool,
          functionName: fnName,
          advertisedUri: uiResourceUri,
          presetArgs,
          context,
        });
        return hostTool(readableName, description, schemaShape, async (args, callId) => {
          log.debug('Claude subscription tool call', { server, tool: originalTool, exposedAs: readableName });
          const { approved, said } = await decidedByFlujo(callId, readableName, fnName, args ?? {});
          if (!approved) {
            const uiLink = await resolveInvokedToolUiLink(server, originalTool, uiResourceUri, undefined, args ?? {});
            return deniedByFlujo(callId, readableName, args ?? {}, refusalText(said),
              uiLink ? { ...uiLink, cancelledReason: refusalText(said), isError: true } : undefined);
          }
          const toolStartedAt = Date.now();
          // Same timeout policy as the OpenAI-path tool loop: the MCP node's
          // toolTimeout (seconds, -1 = none, the default).
          const effectiveArgs = await applyPresetArguments(args ?? {}, presetArgs, context);
          abortController.signal.throwIfAborted();
          await beforeToolDispatch?.(callId);
          abortController.signal.throwIfAborted();
          await authorizePersonaCoreMcp?.(server, callerNodeId);
          // The SDK permission/approval round trip and preset resolution may
          // outlive the advertised MCP client. Check after all async gates.
          const freshness = await toolIdentities.check(fnName);
          if (!freshness.ok) {
            recordToolResult({ id: callId, resultContent: freshness.reason, failed: true });
            return { content: [{ type: 'text', text: freshness.reason }], isError: true };
          }
          const perCallController = ensureToolCallCancel(callId);
          const mcpCallSignal = perCallController
            ? AbortSignal.any([abortController.signal, perCallController.signal])
            : abortController.signal;
          let result: Awaited<ReturnType<typeof mcpService.callTool>>;
          try {
            result = await withToolCallOfRun({ toolCallId: callId, conversationId, runId, ...(nodeId ? { node: { nodeId } } : {}) }, () => mcpService.callTool(
              freshness.tool.server,
              originalTool,
              effectiveArgs,
              timeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
              onToolProgress
                ? (progress) => { if (!toolScopeClosed && !abortController.signal.aborted) onToolProgress({
                    toolCallId: callId,
                    name: readableName,
                    progress: progress.progress,
                    total: progress.total,
                    message: progress.message,
                  }); }
                : undefined,
              callerNodeId,
              mcpCallSignal,
              'model',
              // Issue #413: same canonical run owner key as the ModelHandler and
              // Codex paths, so run-owned Bash sessions are releasable here too.
              ownerScopeForRun({ runId, conversationId }),
              conversationId ? { conversationId } : undefined,
              ...(executionExtensionContext ? [executionExtensionContext] as const : [] as const),
            ));
          } finally {
            clearToolCallCancel(callId);
          }
          // A cooperative MCP abort can still return after the run lease changed.
          // Reject that late result before statistics, resource writes or a
          // transcript message can observe it.
          await afterToolDispatch?.();
          abortController.signal.throwIfAborted();
          if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
          if (runId) {
            const cancelled = Boolean(mcpCallSignal.aborted || toolCancellationReason(result));
            recordStatisticsEvent(createStatisticsEvent({
              type: 'tool.invocation',
              runId,
              node: { id: callerNodeId ?? nodeId ?? 'unknown' },
              tool: { id: originalTool, name: originalTool, kind: 'mcp' },
              provider: { id: server },
              outcome: cancelled ? 'cancelled' : result.success ? 'completed' : 'error',
              durationMs: Math.max(0, Date.now() - toolStartedAt),
              errorClass: !result.success ? classifyStatisticsError(cancelled ? { type: 'cancelled' } : result.error) : undefined,
            }));
          }
          let callResult: CallToolResult;
          let resultContent: string;
          let capturedMedia: import('@/shared/types/model/media').ModelMediaPart[] = [];
          if (result.success) {
            const rawCallResult = result.data as CallToolResult;
            const resultStore = !executionExtensionContext ? (toolResults?.store ?? conversationId) : undefined;
            const captured = await captureAdapterToolResult({
              rawResult: rawCallResult,
              resultStore,
              server,
              toolName: originalTool,
              toolCallId: callId,
              nodeId: callerNodeId,
              settings: runResourceSettings,
              commitDurableMutation,
              onCaptured: conversationId && !executionExtensionContext
                ? entry => executionEventBus.emit(conversationId, {
                    type: 'resource:write',
                    ...(callerNodeId || nodeId ? { node: { nodeId: (callerNodeId ?? nodeId)! } } : {}),
                    server: 'flujo',
                    uri: entry.uri,
                    name: entry.name,
                    mimeType: entry.mimeType,
                    size: entry.size,
                    source: 'tool-result',
                    toolCallId: callId,
                  })
                : undefined,
            });
            const { effectiveResult, liveMediaItems, textResult } = captured;
            capturedMedia = captured.capturedMedia;
            callResult = effectiveResult !== rawCallResult && liveMediaItems.length > 0
              ? { ...effectiveResult, content: [...effectiveResult.content, ...liveMediaItems] }
              : effectiveResult;
            resultContent = JSON.stringify(textResult);
            if (resultStore) {
              try {
                const settings = runResourceSettings ?? await getRunResourceSettings();
                abortController.signal.throwIfAborted();
                if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
                const bounded = await boundToolResult({
                  conversationId: resultStore,
                  toolCallId: callId,
                  server,
                  toolName: originalTool,
                  nodeId: callerNodeId,
                  content: resultContent,
                  settings,
                  contextWindow: model.contextWindow,
                  limit: toolResults?.limit,
                });
                if (bounded.spilled) {
                  resultContent = bounded.content;
                  callResult = withBoundedToolText(effectiveResult, liveMediaItems, bounded.content);
                }
              } catch (err) {
                log.warn('boundToolResult failed on subscription path; keeping full result', err);
              }
            }
          } else {
            resultContent = `Error: ${result.error ?? 'Unknown error'}`;
            callResult = { content: [{ type: 'text', text: resultContent }], isError: true };
          }
          const uiLink = await resolveInvokedToolUiLink(
            server,
            originalTool,
            result.errorType === 'not-allowed' ? undefined : uiResourceUri,
            result.data,
            args ?? {},
          );
          abortController.signal.throwIfAborted();
          if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
          const cancelledReason = toolCancellationReason(result);
          const ui = uiLink
            ? {
                ...uiLink,
                ...(!result.success ? { isError: true } : {}),
                ...(cancelledReason ? { cancelledReason } : {}),
              }
            : undefined;
          recordToolResult({
            id: callId,
            resultContent,
            failed: callResult.isError === true,
            ...(capturedMedia.length ? { media: capturedMedia } : {}),
            ...(ui ? { ui } : {}),
          });
          return callResult;
        });
      });
    const effectiveSdkTools = nativeToolPort
      ? nativeToolPort.advertised.map(advertised => {
          const { shape, fallbackSchema, archiveShape } = buildOwnedToolInputShape(advertised.inputSchema);
          nativeToolShapes.push({ name: advertised.name, properties: archiveShape });
          return tool(advertised.name,
            embedSchemaInDescription(advertised.description, fallbackSchema), shape,
            async (args: Record<string, unknown>, extra: unknown): Promise<CallToolResult> => {
              if (toolScopeClosed) return endedToolResult();
              try {
                // Keep deferred routing bound to the same JSON arguments as
                // permission and the durable broker fingerprint, even if the
                // SDK mutates its callback object during an awaited dispatch.
                const capturedArgs = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
                const callId = takeToolCall(advertised.name, capturedArgs, extra);
                const dispatched = await nativeToolPort.dispatch({
                  toolInvocationId: callId, name: advertised.name, args: capturedArgs,
                  signal: abortController.signal,
                });
                if (toolScopeClosed) throw new Error('Claude tool scope has ended.');
                if (!recordedNativeToolResults.has(callId)) {
                  if (dispatched.kind === 'handoff' && !dispatched.result.isError) {
                    handoffCalls.push({ id: callId, name: advertised.name, args: capturedArgs });
                    if (!(advertised.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.task) {
                      endSpawning = true;
                      plainHandoffUseIds.add(callId);
                    }
                  }
                  recordToolResult({ id: callId, resultContent: dispatched.transcriptText, failed: dispatched.result.isError === true });
                  recordedNativeToolResults.add(callId);
                  if (dispatched.kind === 'handoff' && !dispatched.result.isError) {
                    await nativeOriginalProcessHost!.requestHandoffTermination(nativeToolPort.invocationId);
                  }
                }
                return dispatched.result;
              } catch (error) {
                nativeToolPort.cancel();
                stopClaude();
                throw error;
              }
            });
        })
      : sdkTools;

    const mcpServers = effectiveSdkTools.length > 0
      ? { [SDK_SERVER_NAME]: createSdkMcpServer({ name: SDK_SERVER_NAME, version: '1.0.0', tools: effectiveSdkTools }) }
      : undefined;

    // Replace the subprocess env wholesale (per SDK contract): start with the
    // workspace-isolated Claude runtime, add the OAuth token (or, without one,
    // let the computer's login stand alone), and drop ANTHROPIC_API_KEY so it
    // can't take precedence.
    const childEnv: Record<string, string | undefined> = { ...runtime.env };
    if (apiKey) childEnv.CLAUDE_CODE_OAUTH_TOKEN = apiKey;
    else delete childEnv.CLAUDE_CODE_OAUTH_TOKEN;
    childEnv.CLAUDE_CODE_STARTUP_FAILURE_RESULTS = '1';
    childEnv.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1';
    childEnv.MCP_TOOL_TIMEOUT = MCP_TOOL_TIMEOUT;
    childEnv.MAX_MCP_OUTPUT_TOKENS = String(claudeMcpOutputTokens(runResourceSettings, model.contextWindow, toolResults?.limit));
    delete childEnv.ANTHROPIC_API_KEY;

    // #1408 opt-in warm process: a request that starts a fresh Claude session
    // can take a parked Claude Code process started with exactly these options.
    // Resumed sessions, the native broker paths and extension-bound runs always
    // start Claude Code themselves. They leave processes parked for other
    // requests alone (#1096).
    const warmSetting = !nativeToolPort && !nativeOriginalProcessHost;
    const warmEnabled = warmSetting && !resumeSessionId && !executionExtensionContext;
    // Claude Code adds the account's claude.ai connectors while it starts. A
    // parked process has always finished that, a fresh one often has not, so
    // the model could see different tools. FLUJO denies them anyway (#166);
    // in this mode they stay off so every request offers only FLUJO's tools,
    // including a resumed turn of a session a parked process started.
    if (warmSetting) childEnv.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';

    const hasImages = typeof userContent !== 'string';
    log.debug('createCompletion via Claude Agent SDK', {
      model: model.name,
      toolCount: effectiveSdkTools.length,
      hasSystem: Boolean(instructions),
      hasImages,
      maxTurns: roundLimit(maxTurns),
    });

    // Keep one input iterable open for the query lifetime. Agent SDK streamInput
    // closes stdin when an iterable ends; starting a second finite stream can
    // close the process early or deadlock while waiting for its first result.
    const sdkPromptMessage: SDKUserMessage = {
      type: 'user', parent_tool_use_id: null,
      uuid: uuidv5(canonicalSessionValue({ conversationId, nodeId, historyHash: computeHistoryHash(
        messages,
      ) }), uuidv5.URL) as SDKUserMessage['uuid'],
      message: { role: 'user', content: userContent },
    };
    let inputClosed = false;
    let wakeInput: (() => void) | undefined;
    let queuedDelivery: SteeringDelivery | undefined;
    let activeDelivery: SteeringDelivery | undefined;
    let deliverySettled: Promise<void> | undefined;
    let settleDelivery: (() => void) | undefined;
    const resultCorrelation = new ClaudeResultCorrelation();
    resultCorrelation.submitted(sdkPromptMessage.uuid!);
    let steeringFailure: unknown;
    const closeInput = (): void => { inputClosed = true; wakeInput?.(); };
    let ownedSpawner: ReturnType<typeof createClaudeOwnedProcessSpawner> | undefined;
    async function* promptStream(): AsyncGenerator<SDKUserMessage> {
      if (nativeOriginalProcessHost) {
        if (!ownedSpawner) throw new Error('Native Original child was not prepared.');
        await ownedSpawner.ready;
        await nativeOriginalProcessHost.beforeFirstPrompt();
      }
      yield sdkPromptMessage;
      while (!inputClosed) {
        if (!queuedDelivery) {
          await new Promise<void>(resolve => { wakeInput = resolve; });
          wakeInput = undefined;
          if (inputClosed) break;
        }
        const delivery = queuedDelivery;
        queuedDelivery = undefined;
        if (!delivery) continue;
        activeDelivery = delivery;
        try {
          for (const message of delivery.messages) recordSteeringMessage(message);
          await delivery.beforeSend();
          if (inputClosed || signal?.aborted) throw new Error('Claude steering cancelled before delivery.');
          const steeredWire = await prepareSteeringWireMessages(delivery, {
            model,
            conversationId,
            nodeId,
            commitDurableMutation,
          });
          const uuid = uuidv5(canonicalSessionValue({ conversationId, nodeId, messages: delivery.messages.map(message => message.id) }), uuidv5.URL);
          resultCorrelation.submitted(uuid);
          yield {
            type: 'user', parent_tool_use_id: null, uuid: uuid as SDKUserMessage['uuid'],
            message: { role: 'user', content: buildClaudeSteeringContent(steeredWire, runResourceMarkers) },
          };
          // Advancing the iterable means the SDK accepted the preceding write.
          await delivery.acknowledge();
        } catch (error) {
          delivery.requeue();
          steeringFailure = error;
          stopClaude();
          throw error;
        } finally {
          activeDelivery = undefined;
          settleDelivery?.();
        }
      }
    }

    const prepareToolAuthority = async (toolName: string, input: Record<string, unknown>, opts: { toolUseID: string; signal?: AbortSignal }) => {
      if (toolScopeClosed || abortController.signal.aborted || opts.signal?.aborted) return { behavior: 'deny' as const, message: 'Tool decision cancelled.' };
          if (!toolName.startsWith(`mcp__${SDK_SERVER_NAME}__`)) {
            return { behavior: 'deny' as const, message: `Tool ${toolName} is not permitted for this node.` };
          }
          const readableName = toolName.replace(`mcp__${SDK_SERVER_NAME}__`, '');
          const args = (input ?? {}) as Record<string, unknown>;
          if (nativeToolPort) {
            if (!nativeToolPort.advertised.some(tool => tool.name === readableName) || !opts.toolUseID) {
              return { behavior: 'deny' as const, message: 'Tool is outside the native broker inventory.' };
            }
            const argsJson = canonicalSessionValue(args);
            const priorBinding = nativePermissionBindings.get(opts.toolUseID);
            if (priorBinding && (priorBinding.name !== readableName || priorBinding.argsJson !== argsJson)) {
              return { behavior: 'deny' as const, message: 'Conflicting native SDK tool-use identity.' };
            }
            if (!recordedToolCallIds.has(opts.toolUseID)) {
              recordToolCall({ id: opts.toolUseID, name: readableName, argsJson });
              recordedToolCallIds.add(opts.toolUseID);
              nativePermissionBindings.set(opts.toolUseID, { name: readableName, argsJson });
              pendingToolCalls.set(opts.toolUseID, { name: readableName, argsJson });
            }
            return { behavior: 'allow' as const, updatedInput: input };
          }
          if (!effectiveSdkTools.some(tool => tool.name === readableName) || !opts.toolUseID) {
            return { behavior: 'deny' as const, message: 'Tool is outside the node inventory or has no SDK identity.' };
          }
          const prior = nativePermissionBindings.get(opts.toolUseID);
          const binding = { name: readableName, argsJson: canonicalSessionValue(args) };
          if (prior && (prior.name !== binding.name || prior.argsJson !== binding.argsJson)) {
            return { behavior: 'deny' as const, message: 'Conflicting SDK tool-use identity.' };
          }
          await beforeToolDispatch?.();
          abortController.signal.throwIfAborted();
          if (opts.signal?.aborted) return { behavior: 'deny' as const, message: 'Tool decision cancelled.' };
          const linked = mcpToolUiByReadableName.get(readableName);
          if (linked) {
            await authorizePersonaCoreMcp?.(linked.serverName, toolNameMap?.[linked.functionName]?.nodeId);
            if (!toolIdentities.identity(linked.functionName)) return { behavior: 'deny' as const, message: 'Tool binding is missing.' };
            const freshness = await toolIdentities.check(linked.functionName);
            if (!freshness.ok) return { behavior: 'deny' as const, message: freshness.reason };
          }
          abortController.signal.throwIfAborted();
          if (!prior) {
            nativePermissionBindings.set(opts.toolUseID, binding);
            if (isHandoffToolName(readableName)) pendingToolCalls.set(opts.toolUseID, binding);
          }
          if (shouldEndAgenticTurn?.()) {
            return {
              behavior: 'deny' as const,
              message: 'This agentic turn has ended; no further tools may run.',
            };
          }
          // Handoffs are materialized once at the routing boundary below. Every
          // executable tool, however, becomes visible before approval/execution.
          if (!isHandoffToolName(readableName) && !recordedToolCallIds.has(opts.toolUseID)) {
            recordToolCall(
              {
                id: opts.toolUseID,
                name: readableName,
                argsJson: canonicalSessionValue(args),
              },
              partialToolMessageIds.get(opts.toolUseID),
            );
            recordedToolCallIds.add(opts.toolUseID);
            pendingToolCalls.set(opts.toolUseID, binding);
          }
      return { behavior: 'allow' as const, updatedInput: input };
    };

    const queryOptions: Parameters<typeof query>[0]['options'] = {
        model: model.name,
        env: childEnv,
        cwd: runtime.workingDirectory,
        // SDK isolation mode: never load ~/.claude, project .claude settings,
        // CLAUDE.md, hooks, plugins, or MCP servers from the host filesystem.
        settingSources: [],
        permissionMode: 'default',
        verbatimPrompts: true,
        abortController,
        ...(roundLimit(maxTurns) ? { maxTurns: roundLimit(maxTurns) } : {}),
        includePartialMessages: true,
        ...(model.reasoningEffort && model.reasoningEffort !== 'minimal' && model.reasoningEffort !== 'ultra'
          ? {
              effort: model.reasoningEffort as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
            }
          : {}),
        // #154: resume the persisted session so its prior turns are loaded
        // NATIVELY and only the delta (userContent above) is sent this turn.
        // forkSession is left unset ⇒ the resumed session CONTINUES (same id,
        // appends), which is what accumulates context across turns.
        ...(resumeSessionId ? { resume: resumeSessionId } : {}),
        systemPrompt: { type: 'custom', prompt: systemPrompt, snapshot: systemPromptPolicy !== 'per-turn' },
        // Disable Claude Code's built-in tool suite so ONLY FLUJO's MCP tools are
        // offered to the model (issue #166). `tools: []` is the SDK-documented
        // "disable all built-ins" switch; `disallowedTools` explicitly removes the
        // known built-ins from the model's context as drift-proof defence-in-depth
        // (belt-and-suspenders with the canUseTool deny below). A tools-less node
        // therefore exposes zero tools and the model can't "know about" any it
        // isn't permitted to call.
        tools: [],
        disallowedTools: CLAUDE_BUILTIN_TOOLS,
        // NOTE: deliberately NOT setting `allowedTools` — entries there are
        // auto-allowed and BYPASS canUseTool, which would skip the approval gate.
        // PreToolUse always enforces node/broker authority and binds tool ids.
        // canUseTool supplies human decisions after that mandatory gate, and
        // each tool handler checks that decision again (decidedByFlujo).
        ...(mcpServers ? { mcpServers } : {}),
        hooks: {
          PreToolUse: [{ hooks: [async (hook, _id, options) => {
            if (hook.hook_event_name !== 'PreToolUse') return {};
            try {
              const decision = await prepareToolAuthority(hook.tool_name, (hook.tool_input ?? {}) as Record<string, unknown>, {
                toolUseID: hook.tool_use_id, signal: options.signal,
              });
              return { hookSpecificOutput: { hookEventName: 'PreToolUse',
                ...(decision.behavior === 'deny' ? { permissionDecision: 'deny', permissionDecisionReason: decision.message }
                  : requestToolApproval && !callerSteps.callerName(hook.tool_name)
                    ? { permissionDecision: 'ask', permissionDecisionReason: 'FLUJO requires a human decision.' } : {}),
              } };
            } catch (error) {
              toolAuthorityFailure = error;
              stopClaude();
              return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'FLUJO tool authority is no longer current.' } };
            }
          }] }],
          // Runs once every tool call of a model turn has answered, before the
          // next model request. `continue: false` after a plain handoff ends
          // Claude Code's work there, so no further turn is paid for (#1414).
          PostToolBatch: [{ hooks: [async hook => hook.hook_event_name === 'PostToolBatch'
            && hook.tool_calls.some(call => plainHandoffUseIds.has(call.tool_use_id))
            ? { continue: false, stopReason: 'FLUJO handed this run off.' }
            : {}] }],
          SessionStart: [{ hooks: [claudeCompactionCarryHook(() => [...messages, ...transcript],
            () => { sessionReusable = false; })] }],
        },
        canUseTool: async (toolName, input, opts) => {
          try {
          const authority = await prepareToolAuthority(toolName, input, opts);
          if (authority.behavior === 'deny') return authority;
          const readableName = toolName.replace(`mcp__${SDK_SERVER_NAME}__`, '');
          const args = (input ?? {}) as Record<string, unknown>;
          // Human-in-the-loop: when an approval gate is wired, block until the
          // user decides (surfaced to FLUJO's tool-approval UI). Otherwise auto-allow.
          // A caller tool is approved by the caller that runs it.
          if (requestToolApproval && !callerNames.has(readableName)) {
            const linkedTool = mcpToolUiByReadableName.get(readableName);
            let decision = approvalDecisions.get(opts.toolUseID);
            if (!decision) {
              decision = requestToolApproval({ id: opts.toolUseID, name: readableName, offeredAs: linkedTool?.functionName ?? readableName, args,
                ...(opts.decisionReason ? { decisionReason: opts.decisionReason } : {}),
              });
              approvalDecisions.set(opts.toolUseID, decision);
            }
            const { approved, said } = await decision;
            const stillCurrent = await prepareToolAuthority(toolName, input, opts);
            if (stillCurrent.behavior === 'deny') return stillCurrent;
            if (approved) {
              return { behavior: 'allow', updatedInput: input };
            }
            const rejectionText = refusalText(said);
            if (recordedDenials.has(opts.toolUseID)) return { behavior: 'deny', message: rejectionText };
            recordedDenials.add(opts.toolUseID);
            if (!recordedToolCallIds.has(opts.toolUseID)) {
              recordToolCall({ id: opts.toolUseID, name: readableName, argsJson: JSON.stringify(args) });
              recordedToolCallIds.add(opts.toolUseID);
            }
            pendingToolCalls.delete(opts.toolUseID);
            const uiLink = linkedTool
              ? await resolveInvokedToolUiLink(
                  linkedTool.serverName,
                  linkedTool.toolName,
                  linkedTool.advertisedUri,
                  undefined,
                  args,
                )
              : undefined;
            abortController.signal.throwIfAborted();
            if (toolScopeClosed || opts.signal?.aborted) return { behavior: 'deny', message: 'Tool decision cancelled.' };
            // On rejection the SDK never calls the tool handler, so record the
            // rejected call here — otherwise it (and the rejection) wouldn't show
            // up in the conversation transcript at all.
            recordToolResult({
              id: opts.toolUseID,
              resultContent: rejectionText,
              failed: true,
              ...(uiLink
                ? {
                    ui: {
                      ...uiLink,
                      cancelledReason: rejectionText,
                      isError: true,
                    },
                  }
                : {}),
            });
            return { behavior: 'deny', message: rejectionText };
          }
          return { behavior: 'allow', updatedInput: input };
          } catch (error) {
            // The SDK translates callback rejections into ordinary tool
            // denials. Keep host authority/approval failures at the invocation
            // boundary, as the mandatory PreToolUse hook already does.
            toolAuthorityFailure = error;
            stopClaude();
            return { behavior: 'deny', message: 'FLUJO tool authority is no longer current.' };
          }
        },
    };

    let dispatchId: string | undefined;
    try {
      dispatchId = await onSdkRequest?.({
        adapter: 'claude-cli',
        operation: 'query',
        request: { prompt: sdkPromptMessage, options: queryOptions,
          sessionLifecycle: { requestedPromptPolicy: systemPromptPolicy, requestedPromptHash: sessionValueHash(systemPrompt),
            snapshot: systemPromptPolicy !== 'per-turn', resumeReason, resumedSession: resumeSessionId,
            accountingScope: 'completion-delta-from-session-checkpoint', costBasis: 'sdk-estimate',
            ...runtimeIdentity, runtime: 'isolated runtime; observed CLI version in init events' },
          ownedToolShapes: nativeToolPort ? nativeToolShapes : hostToolShapes },
      });
      if (nativeToolPort && dispatchId !== nativeToolPort.invocationId) {
        throw new Error('Native Claude SDK dispatch receipt differs from its broker origin.');
      }
    } catch (archiveError) {
      if (nativeToolPort || signal?.aborted || isConversationDurabilityError(archiveError)) {
        closeInput();
        abortController.abort();
        signal?.removeEventListener('abort', onExternalAbort);
        throw archiveError;
      }
      try { rethrowFlowExecutionAuthorityError(archiveError); }
      catch (authorityError) {
        closeInput();
        abortController.abort();
        signal?.removeEventListener('abort', onExternalAbort);
        throw authorityError;
      }
      log.warn('Could not archive Claude Agent SDK request', archiveError);
    }

    // Everything the process is started with. The environment carries the
    // account's token and the workspace's private Claude home. The SDK adds
    // CLAUDE_AGENT_SDK_VERSION to this process's environment on its first
    // query and to every child it starts, so it is left out of the match.
    const warmShape: Record<string, unknown> | undefined = warmEnabled ? {
      version: 1,
      env: { ...childEnv, CLAUDE_AGENT_SDK_VERSION: undefined },
      options: { ...queryOptions, env: undefined, abortController: undefined, canUseTool: undefined, hooks: undefined, mcpServers: undefined },
      tools: effectiveSdkTools.map(definition => ({ name: definition.name, description: definition.description })),
      toolShapes: hostToolShapes,
    } : undefined;
    const requestPreToolUse = queryOptions.hooks!.PreToolUse![0].hooks[0];
    const requestPostToolBatch = queryOptions.hooks!.PostToolBatch![0].hooks[0];
    const requestSessionStart = queryOptions.hooks!.SessionStart![0].hooks[0];
    // In the same opt-in mode the answer does not wait for the used process to
    // exit (about 0.7 s on Windows); it is told to stop and exits on its own.
    // A turn that records a session for later resume still waits, so the
    // session file is complete before the next turn reads it.
    const exitInBackground = Boolean(warmShape) && !sessionTracking;
    let claimedSpare: ReturnType<typeof takeClaudeSpare>;

    let response: ReturnType<typeof query>;
    await assertHostAccess('command-line-model');
    try {
      if (nativeOriginalProcessHost) {
        await nativeOriginalProcessHost.assertTurnBudget(queryOptions.maxTurns);
        ownedSpawner = createClaudeOwnedProcessSpawner({
          owner: nativeOriginalProcessHost,
          requestSdkStop: () => stopClaude(),
          register: process => nativeOriginalProcessHost.register(process),
          stderr: queryOptions.stderr,
        });
        queryOptions.spawnClaudeCodeProcess = ownedSpawner.spawnClaudeCodeProcess;
      }
      traceMark('claude.query');
      const spare = warmShape ? takeClaudeSpare(warmShape) : undefined;
      if (warmShape && !spare) {
        const differing = explainClaudeSpareMiss(warmShape);
        if (differing.length) {
          traceMark(`claude.spareMiss:${differing.slice(0, 5).join('+')}`);
          log.debug('No parked Claude process matches this request', { differing });
        }
      }
      const binding: ClaudeSpareBinding | undefined = spare ? {
        canUseTool: queryOptions.canUseTool!,
        preToolUse: requestPreToolUse,
        postToolBatch: requestPostToolBatch,
        sessionStart: requestSessionStart,
        tools: new Map(effectiveSdkTools.map(definition => [definition.name, definition.handler as ClaudeSpareToolHandler])),
      } : undefined;
      const warmResponse = spare && binding
        ? await claimClaudeSpare(spare, { prompt: promptStream, cwd: runtime.workingDirectory, binding, signal: abortController.signal })
        : undefined;
      if (warmResponse) {
        claimedSpare = spare;
        traceMark('claude.claimed');
      }
      response = warmResponse ?? query({ prompt: promptStream(), options: queryOptions });
      const running = response as { interrupt?: () => Promise<unknown> };
      interruptClaudeTurn = () => {
        try { void running.interrupt?.()?.catch?.(() => undefined); } catch { /* The process is already gone. */ }
      };
    } catch (error) {
      closeInput();
      abortController.abort();
      signal?.removeEventListener('abort', onExternalAbort);
      if (dispatchId && onSdkRequestResult) {
        try {
          await onSdkRequestResult({ dispatchId, outcome: signal?.aborted ? 'cancelled' : 'error' });
        } catch (archiveError) {
          if (!isConversationDurabilityError(archiveError)) {
            if (nativeToolPort) throw archiveError;
            rethrowFlowExecutionAuthorityError(archiveError);
            log.warn('Could not update Claude Agent SDK request archive', archiveError);
          }
        }
      }
      throw error;
    }

    const watcher = watchSteering({
      source: steeringSource({ steering, consumeSteeringMessages } as CompletionInput),
      canDeliver: () => !inputClosed && !signal?.aborted && !queuedDelivery && !activeDelivery
        && unansweredTools.size === 0 && handoffCalls.length === 0 && !shouldEndAgenticTurn?.(),
      deliver: async delivery => {
        deliverySettled = new Promise<void>(resolve => { settleDelivery = resolve; });
        queuedDelivery = delivery;
        wakeInput?.();
      },
      onError: error => { steeringFailure = error; stopClaude(); closeInput(); },
    });

    let resultText = '';
    // The latest frame Claude Code wrote itself (see claudeSyntheticFrame).
    // It names the failure when the stream ends without a result.
    let sdkDiagnostic: { error: string; text: string } | undefined;
    let backgroundTasks = 0;
    let ambientTasks = 0;
    let foregroundSettled = false;
    let nativeSdkTerminal = false;
    /** The latest message of the main conversation ended by itself: Claude had nothing more to do. */
    let answerEnded = false;
    let interruptedBeforeTeardown = false;
    let nativeHandoffTerminated = false;
    let nativeLiveObserved = false;
    let accumulatedText = '';
    // Result totals and per-request stream usage have different scopes. Track
    // them separately and deduplicate assistant frames by their API message id.
    const usageTracker = new ClaudeUsageTracker(resumeCheckpoint);
    // Whether we streamed at least one assistant text turn live (below). If so,
    // the final answer is already in the transcript and we must not re-emit the
    // concatenated text at the end (it would duplicate in the UI).
    let streamedText = false;
    const assistantFrameIds = new Set<string>();
    const partialToolBlocks = new Map<string, { messageId: string; toolUseId: string }>();
    // Live-draft correlation key. `SDKPartialAssistantMessage.uuid` is a FRESH
    // uuid on EVERY stream event (verified against SDK 0.3.220: message_start,
    // each content_block_delta and the durable `assistant` frame all carry
    // different uuids), so it can NOT identify the message being streamed.
    // Keying drafts on it made every token chunk open its own bubble and none of
    // them reconciled with the durable message (issue: fragmented + duplicated
    // Claude streaming). The API message id (`msg_…`) IS stable: it arrives on
    // `message_start` and is repeated on every assistant frame of that message
    // (`message.id`), so both sides derive the SAME transcript id from it. The
    // wrapper uuid stays as a last-resort fallback for synthetic/older streams.
    let streamApiMessageId: string | undefined;
    // Append text/media onto an already-recorded transcript message and re-emit
    // it, so the live view and persistence reconcile onto ONE bubble. Returns
    // false when no message with that id exists yet.
    const appendToRecordedMessage = (
      messageId: string,
      text: string,
      media: ReturnType<typeof extractNativeMediaParts>,
    ): boolean => {
      const index = transcript.findIndex(m => m.id === messageId);
      if (index < 0) return false;
      const prior = transcript[index];
      const merged = {
        ...prior,
        content: `${typeof prior.content === 'string' ? prior.content : ''}${text}`,
        ...(media.length ? { media: [...(prior.media ?? []), ...media] } : {}),
      } as FlujoChatMessage;
      transcript[index] = merged;
      onTranscriptMessage?.(merged);
      return true;
    };
    // Aborted-frame reconciliation (Agent SDK >= 0.3.220): an assistant frame
    // can arrive with wrapper-level `aborted: true` — the stream was cut
    // mid-word (e.g. max-output-tokens recovery, interrupt) and the SDK then
    // CONTINUES the same prose in a follow-up assistant frame with a NEW uuid.
    // Without merging, the draft bubble keyed to the first uuid survives as one
    // message ("Toolchain conf") and the continuation becomes a second one
    // ("irmed. Now building…"). Track the open aborted prose so both its live
    // deltas and its durable continuation reconcile onto ONE stable message id.
    let pendingAbortedProse: { messageId: string } | undefined;
    // Issue #1412: the SDK answers a tool's control requests (PreToolUse,
    // canUseTool, the handler) as soon as they arrive, apart from the message
    // stream this loop reads. So a plain handoff can be recorded while frames
    // of the turn that called it, including that turn's answer text, are still
    // unread. Until the loop has read the handoff's own tool_use frame, it
    // keeps reading that turn instead of ending at once. A top-level user
    // frame (tool results come after the turn that called the tools) or the
    // run's result ends that turn for good, so nothing after it is read.
    // Native broker runs keep the immediate end.
    const readHandoffUseIds = new Set<string>();
    let handoffTurnOver = false;
    const handoffTurnUnread = (message: unknown): boolean => {
      if (nativeToolPort || !endSpawning || handoffTurnOver) return false;
      const frame = message as { type?: string; parent_tool_use_id?: string | null };
      if (frame.type === 'result' || (frame.type === 'user' && !frame.parent_tool_use_id)) {
        handoffTurnOver = true;
        return false;
      }
      return handoffCalls.some(call => call.id !== undefined && !readHandoffUseIds.has(call.id));
    };
    // Issue #1414: after a plain handoff Claude Code stops by itself (the
    // PostToolBatch hook). Stopping it from here as soon as the handoff turn
    // was read raced the hook's answer, and Claude Code then asked the model
    // for one more, paid turn. So the loop reads on quietly through the end
    // of that turn and its tool results, recording nothing, until Claude
    // Code's own result. A frame of a new model turn still ends it at once,
    // as before; if neither comes within HANDOFF_STOP_WAIT_MS, it is stopped
    // the way it was before this wait.
    let handoffStopTimer: ReturnType<typeof setTimeout> | undefined;
    let handoffStopWaitOver = false;
    const awaitingHandoffStop = (message: unknown): boolean => {
      if (nativeToolPort || !endSpawning || handoffStopWaitOver) return false;
      const frame = message as { type?: string; parent_tool_use_id?: string | null; event?: { type?: string } };
      const endOfHandoffTurn = (frame.type === 'user' && !frame.parent_tool_use_id)
        || frame.type === 'system' || frame.type === 'rate_limit_event'
        || (frame.type === 'stream_event' && frame.event?.type !== 'message_start');
      if (!endOfHandoffTurn) return false;
      handoffStopTimer ??= setTimeout(() => {
        handoffStopWaitOver = true;
        stopClaude();
      }, HANDOFF_STOP_WAIT_MS);
      return true;
    };

    // The message loop, extracted so an external cancellation can race it: the
    // SDK does NOT reliably throw when its abortController fires mid-turn — the
    // iterator often just ends "normally" (no result message) after draining,
    // which previously made a cancelled run look like a completed one built
    // from partial text. Racing the loop against the signal both surfaces the
    // cancellation AND returns within the cancel-poll cadence instead of
    // waiting out the subprocess teardown.
    let allowanceObservation: ReturnType<typeof collectClaudeAllowance> | undefined;
    const allowanceKey = allowanceAccountKey('claude', accountIdentity);
    let limitResetsAt: number | undefined;
    let tracedFirstMessage = false;
    let tracedFirstDelta = false;
    /** Claude Code can go away between a finished answer and its result message; that answer counts. */
    const answeredWithoutResult = (): boolean => answerEnded && streamedText && !nativeToolPort && !nativeSdkTerminal
      && !sdkDiagnostic && !signal?.aborted && backgroundTasks === 0 && resultCorrelation.pendingCount <= 1
      && !queuedDelivery && !activeDelivery;
    const messagesUntilGone = async function* () {
      try { yield* exitInBackground ? withoutExitWait(response) : response; }
      catch (error) { if (!answeredWithoutResult()) throw error; }
    };
    const messageLoop = async (): Promise<void> => {
      for await (const message of messagesUntilGone()) {
        if (!tracedFirstMessage) { tracedFirstMessage = true; traceMark('claude.firstMessage'); }
        if (message.type === 'system' && message.subtype === 'init') traceMark('claude.init');
        logClaudeCompaction(message);
        if (!tracedFirstDelta && message.type === 'stream_event' && (message as SDKPartialAssistantMessage).event.type === 'content_block_delta') {
          tracedFirstDelta = true; traceMark('claude.firstDelta');
        }
        if (message.type === 'result') traceMark('claude.result');
        // An issued descendant can lose saved lineage while its SDK still
        // yields messages. Fence every frame before live/transcript/usage callbacks.
        await nativeOriginalProcessHost?.assertOutputCurrent();
        // Observe the existing initialized query only; this never starts another model turn.
        if (!allowanceObservation && !signal?.aborted) {
          allowanceObservation = collectClaudeAllowance(response, allowanceKey);
        }
        const streamType = message.type === 'stream_event'
          ? (message as SDKPartialAssistantMessage).event.type : undefined;
        const liveProgress = message.type === 'assistant'
          || (message.type === 'stream_event' && (
            streamType === 'message_start' || streamType === 'content_block_start'
            || streamType === 'content_block_delta' || streamType === 'message_delta'));
        if (nativeToolPort && !nativeLiveObserved && !signal?.aborted && liveProgress) {
          await onNativeSdkLive?.();
          nativeLiveObserved = true;
        }
        // Terminal controls such as meeting silence flip this predicate from a
        // local tool executor. Stop before forwarding steering, recording prose,
        // or allowing the SDK to begin another model/tool turn.
        if (shouldEndAgenticTurn?.()) {
          endedByCaller = true;
          stopClaude();
          break;
        }
        // This also runs for partial stream events, so a correction does not
        // wait for a long agentic SDK call to finish before reaching Claude.
        await watcher.poll();
        // Capture the SDK session id (present on system/assistant/result
        // messages) for the #154 session registry, before any early break.
        const sid = (message as { session_id?: unknown }).session_id;
        if (typeof sid === 'string' && sid && !(message as { parent_tool_use_id?: string | null }).parent_tool_use_id) {
          if ((capturedSessionId && capturedSessionId !== sid) || (resumeSessionId && resumeSessionId !== sid)) {
            throw new Error('Claude root session lineage changed during the invocation.');
          }
          capturedSessionId = sid;
        }
        if (signal?.aborted) break;
        if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
          backgroundTasks = message.tasks.filter(task => !task.ambient).length;
          ambientTasks = message.tasks.length - backgroundTasks;
        }
        if (message.type === 'system' || message.type === 'rate_limit_event') {
          const text = (key: string) => { const value = propertyOf(message, key); return typeof value === 'string' ? value : undefined; };
          const count = (key: string) => { const value = propertyOf(message, key); return typeof value === 'number' ? value : undefined; };
          onSessionEvent?.({ kind: text('subtype') ?? message.type, state: text('state') ?? text('status')
            ?? (message.type === 'rate_limit_event' ? message.rate_limit_info.status : undefined),
            attempt: count('attempt'), retryDelayMs: count('retry_delay_ms'), terminalReason: text('terminal_reason'),
            runtimeVersion: text('claude_code_version') });
        }
        if (message.type === 'rate_limit_event') {
          for (const allowanceSignal of claudeRateLimitSignals(message.rate_limit_info)) recordAllowanceSignal(allowanceKey, allowanceSignal);
          if (message.rate_limit_info.status === 'rejected') limitResetsAt = message.rate_limit_info.resetsAt;
        }
        // Once cancelled, stop recording/streaming anything the detached loop
        // may still drain out of the dying subprocess.
        if (signal?.aborted) break;
        recordAnswersByClaude(message);
        usageTracker.observe(message);
        if (message.type === 'system' && message.subtype === 'session_state_changed' && message.state === 'idle'
          && foregroundSettled && backgroundTasks === 0 && resultCorrelation.pendingCount === 0 && !queuedDelivery && !activeDelivery) {
          closeInput();
          break;
        }
        // Plain handoffs end after their own turn. Spawn handoffs continue
        // until the model produces a turn without another spawn call.
        let readingHandoffTurn = false;
        if (handoffCalls.length > 0 && endSpawning) {
          readingHandoffTurn = handoffTurnUnread(message);
          if (!readingHandoffTurn) {
            if (awaitingHandoffStop(message)) continue;
            stopClaude();
            break;
          }
        }
        if (message.type === 'stream_event' && !message.parent_tool_use_id) {
          if (message.event.type === 'message_start') answerEnded = false;
          else if (message.event.type === 'message_delta') answerEnded = message.event.delta?.stop_reason === 'end_turn';
        }
        if (message.type === 'stream_event' && !readingHandoffTurn) {
          const partial = message as SDKPartialAssistantMessage;
          const event = partial.event;
          // Stable per-API-message key (see streamApiMessageId above).
          if (event.type === 'message_start') {
            streamApiMessageId = event.message?.id;
          } else if (event.type === 'message_stop') {
            callerSteps.messageStopped(streamApiMessageId ?? partial.uuid);
            streamApiMessageId = undefined;
          }
          const frameKey = streamApiMessageId ?? partial.uuid;
          if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
            callerSteps.blockStarted(frameKey, event.index, event.content_block.id, event.content_block.name);
            const messageId = `stream_claude_${frameKey}_tool_${event.index}`;
            partialToolBlocks.set(`${frameKey}:${event.index}`, {
              messageId,
              toolUseId: event.content_block.id,
            });
            partialToolMessageIds.set(event.content_block.id, messageId);
            onModelDelta?.({
              messageId,
              toolCallDelta: {
                index: 0,
                id: event.content_block.id,
                nameDelta: event.content_block.name,
              },
            });
          } else if (event.type === 'content_block_delta') {
            if (event.delta.type === 'text_delta' && event.delta.text) {
              onModelDelta?.({
                // Continuation deltas of an aborted turn keep the FIRST frame's
                // id so the UI appends into the same bubble instead of opening
                // a second mid-word draft under the continuation's new uuid.
                messageId: pendingAbortedProse?.messageId ?? `stream_claude_${frameKey}`,
                contentDelta: event.delta.text,
              });
            } else if (event.delta.type === 'input_json_delta' && event.delta.partial_json) {
              callerSteps.argumentsDelta(frameKey, event.index, event.delta.partial_json);
              const toolBlock = partialToolBlocks.get(`${frameKey}:${event.index}`);
              if (toolBlock) {
                onModelDelta?.({
                  messageId: toolBlock.messageId,
                  toolCallDelta: {
                    index: 0,
                    argumentsDelta: event.delta.partial_json,
                  },
                });
              }
            }
          }
        } else if (message.type === 'assistant') {
          if (assistantFrameIds.has(message.uuid)) continue;
          assistantFrameIds.add(message.uuid);
          const syntheticError = claudeSyntheticFrameError(message);
          if (syntheticError) {
            const blocks = Array.isArray(message.message?.content) ? message.message.content : [];
            sdkDiagnostic = { error: syntheticError,
              text: blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('').trim() };
            onSessionEvent?.({ kind: 'api_error', state: syntheticError });
            continue;
          }
          const assistant = (message as { message?: { id?: string; content?: unknown; usage?: SdkUsage } }).message;
          const content = assistant?.content;
          callerSteps.assistantFrame(content);
          let turnText = '';
          const turnMedia = extractNativeMediaParts(content);
          let turnHandoffUses = 0;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block?.type === 'text' && typeof block.text === 'string') turnText += block.text;
              // SDK MCP tool names arrive namespaced (mcp__<server>__<tool>),
              // so match handoff tool_use blocks on the bare name.
              if (block?.type === 'tool_use' && typeof (block as { name?: unknown }).name === 'string') {
                const rawName = (block as { name: string }).name;
                const bare = rawName.includes('__') ? rawName.slice(rawName.lastIndexOf('__') + 2) : rawName;
                if (isHandoffToolName(bare)) {
                  turnHandoffUses++;
                  const useId = (block as { id?: unknown }).id;
                  if (typeof useId === 'string') readHandoffUseIds.add(useId);
                }
              }
            }
          }
          // Spawning ended: the model produced a turn with no further handoff
          // call after spawning at least one worker. Stop BEFORE accumulating
          // it so the model can't narrate post-handoff.
          if (handoffCalls.length > 0 && turnHandoffUses === 0 && !readingHandoffTurn) {
            stopClaude();
            break;
          }
          // Mid-spawn narration (between successive spawn calls) is mid-action
          // plumbing, not the node's answer — the routing turn's own prose
          // (before any handoff was recorded, or read late per #1412) is still
          // preserved below.
          if ((turnText || turnMedia.length > 0) && (handoffCalls.length === 0 || readingHandoffTurn)) {
            if (isMalformedClaudeToolCallProse(turnText)) {
              // Quarantine the complete contaminated SDK turn. Keeping adjacent
              // prose would require guessing a safe boundary; skipping it keeps
              // the text out of transcript, live callbacks, persistence and
              // later prompt replay while the terminal SDK result still follows
              // the adapter's existing success/error path.
              log.warn('Quarantined malformed Claude tool-call prose (#298)');
              pendingAbortedProse = undefined;
            } else {
              accumulatedText += turnText;
              // Wrapper-level truncation flag: this frame's prose was cut
              // mid-stream and the SDK will continue it in the next assistant
              // frame (new uuid). See pendingAbortedProse above.
              const frameAborted = (message as { aborted?: boolean }).aborted === true;
              // Durable id derived from the API message id, exactly like the
              // live drafts above, so the streamed bubble and this message are
              // ONE UI message. Continuation frames of an aborted turn keep the
              // first frame's id instead.
              const messageId = pendingAbortedProse?.messageId
                ?? `stream_claude_${assistant?.id ?? message.uuid}`;
              // Fold into an existing message when this id was already
              // recorded: an aborted turn's continuation, or a second text
              // block of the SAME API message arriving as its own frame
              // (interleaved text/tool_use turns). Otherwise stream THIS turn's
              // narration live as its own assistant message, so the UI shows
              // Claude's step-by-step reasoning interleaved with the tool calls
              // (which already stream via recordToolPair) instead of arriving as
              // one block after the whole (possibly long) run.
              if (!appendToRecordedMessage(messageId, turnText, turnMedia)) {
                recordMessage(
                  {
                    role: 'assistant',
                    content: turnText,
                    ...(turnMedia.length ? { media: turnMedia } : {}),
                  },
                  messageId,
                );
              }
              pendingAbortedProse = frameAborted ? { messageId } : undefined;
              streamedText = true;
            }
          } else if (pendingAbortedProse) {
            // A text-less frame (e.g. pure tool_use turn) closes any open
            // aborted prose — later text belongs to a NEW message, not the
            // truncated one.
            pendingAbortedProse = undefined;
          }
        } else if (message.type === 'result') {
          const attribution = resultCorrelation.result(message);
          if (attribution.duplicate) continue;
          const terminalReason = message.terminal_reason;
          onSessionEvent?.({ kind: 'result', terminalReason });
          if (terminalReason && terminalReason !== 'completed' && handoffCalls.length === 0) {
            const errs = (message as { errors?: string[] }).errors;
            const reported = Array.isArray(errs) && errs.length ? errs.join('; ')
              : (message as { result?: string }).result?.trim();
            const detail = reported && withoutCredential(reported);
            throw claudeTerminalError(`Claude invocation incomplete: ${terminalReason}${detail ? ` (${detail.slice(0, 500)})` : ''}`,
              message, limitResetsAt);
          }
          await nativeOriginalProcessHost?.observeSdkUsage(message);
          for (const denial of message.permission_denials ?? []) {
            if (unansweredTools.has(denial.tool_use_id)) recordToolResult({ id: denial.tool_use_id, resultContent: 'tool denied by Claude permission policy', failed: true });
          }
          if (message.subtype === 'success' && !message.is_error) {
            resultText = (message as { result?: string }).result ?? '';
            nativeSdkTerminal = true;
          } else if (handoffCalls.length === 0) {
            const errs = (message as { errors?: string[] }).errors;
            const errorResult = message.is_error ? (message as { result?: string }).result : undefined;
            const rawDetail = Array.isArray(errs) && errs.length ? errs.join('; ')
              : errorResult?.trim() || (message.is_error ? 'SDK reported an error result' : message.subtype);
            const redacted = withoutCredential(rawDetail);
            // The run loop lands a step whose rounds ran out calmly; it reads the subtype from this text.
            const detail = message.subtype === 'error_max_turns' && !redacted.includes('max_turns') ? `${redacted} (error_max_turns)` : redacted;
            throw claudeTerminalError(`Claude subscription run failed: ${detail}`, message, limitResetsAt);
          }
          await watcher.poll();
          if (attribution.settled && (queuedDelivery || activeDelivery)) await deliverySettled;
          foregroundSettled = attribution.settled;
          if (attribution.settled && backgroundTasks === 0 && resultCorrelation.pendingCount === 0 && !queuedDelivery && !activeDelivery) {
            closeInput();
            break;
          }
        }
      }
    };

    let dispatchOutcome: 'completed' | 'error' | 'cancelled' = 'completed';
    let primaryFailure = false;
    try {
      if (signal) {
        // Race the loop against cancellation. If the signal fires first we throw
        // immediately (ModelHandler maps it to 'cancelled'); the SDK's own abort
        // (chained via onExternalAbort) tears the subprocess down in the
        // background, and the detached loop's guard above keeps it from
        // recording anything more. Its eventual settle is explicitly swallowed.
        let onAbort: (() => void) | undefined;
        const cancelPromise = new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error('Claude subscription run cancelled by user.'));
          signal.addEventListener('abort', onAbort!, { once: true });
        });
        const loopPromise = messageLoop();
        try {
          await Promise.race([loopPromise, cancelPromise]);
        } finally {
          if (onAbort) signal.removeEventListener('abort', onAbort);
          loopPromise.catch(() => { /* late teardown rejection — already handled */ });
        }
        // The probe-observed SDK behavior: an aborted query can END the loop
        // normally (no throw, no result). Never let that read as success.
        if (signal.aborted && handoffCalls.length === 0) {
          throw new Error('Claude subscription run cancelled by user.');
        }
      } else {
        await messageLoop();
      }
      if (steeringFailure) throw steeringFailure;
      if (toolAuthorityFailure) throw toolAuthorityFailure;
      if (!handoffCalls.length && !endedByCaller && (!nativeSdkTerminal || !foregroundSettled || backgroundTasks > 0
        || resultCorrelation.pendingCount > 0 || queuedDelivery || activeDelivery || (nativeToolPort && unansweredTools.size > 0))) {
        if (sdkDiagnostic) {
          throw new Error(`Claude subscription run failed: ${withoutCredential(sdkDiagnostic.text || sdkDiagnostic.error)}`);
        }
        if (!answeredWithoutResult()) {
          throw new Error('Claude stream ended before a terminal result settled all submitted turns, tools and background work.');
        }
        log.warn('Claude Code went away right after its finished answer; the next turn starts from the saved chat', { conversationId, nodeId });
        sessionReusable = false;
      }
      if (unansweredTools.size && !handoffCalls.length && !endedByCaller) {
        log.warn('Claude Code ended its turn while tool calls had no answer; the next turn starts from the saved chat', {
          conversationId, nodeId, toolCalls: unansweredTools.size });
        for (const callId of unansweredTools) {
          pendingToolCalls.delete(callId);
          clientToolRelay?.withdraw?.(callId);
        }
        answerOpenToolCalls(transcript, unansweredTools, onTranscriptMessage);
        sessionReusable = false;
      }
    } catch (err) {
      // A handoff aborts the run on purpose; only genuine errors (including an
      // external cancellation, mapped to 'cancelled' by ModelHandler) propagate.
      if (handoffCalls.length === 0 && !endedByCaller) {
        primaryFailure = true;
        dispatchOutcome = signal?.aborted ? 'cancelled' : 'error';
        // Drop any tracked session on a genuine error/cancellation so a later
        // turn never resumes a corrupted or half-torn-down session (#154 — the
        // "drop the cached session on error" contract coordinated with #151).
        if (sessionTracking) await invalidateSession(sessionTracking.key);
        throw toolAuthorityFailure ?? err;
      }
    } finally {
      clearTimeout(handoffStopTimer);
      toolScopeClosed = true;
      callerSteps.close();
      traceMark('claude.teardown');
      interruptedBeforeTeardown = abortController.signal.aborted;
      closeInput();
      let teardownFailure: unknown;
      const finish = async (action: () => unknown): Promise<boolean> => {
        try { await action(); return true; }
        catch (error) {
          teardownFailure ??= error;
          dispatchOutcome = signal?.aborted ? 'cancelled' : 'error';
          return false;
        }
      };
      await finish(async () => {
        if (allowanceObservation && !signal?.aborted && !interruptedBeforeTeardown) {
          const observation = await allowanceObservation;
          recordAllowanceSnapshot(allowanceKey, claudeAllowanceSnapshot(observation));
        }
      });
      traceMark('claude.allowance');
      const streamClosed = await finish(() => response.close?.());
      traceMark('claude.closed');
      // Close also cancels outstanding local callbacks, including queries
      // that naturally ended or threw without an external stop signal.
      abortController.abort();
      clearAllToolCallCancels();
      const processExited = await finish(async () => {
        if (nativeOriginalProcessHost) {
          await nativeOriginalProcessHost.waitForExit();
          if (handoffCalls.length && nativeToolPort && !signal?.aborted) {
            if (!nativeToolPort.confirmHandoffTermination) throw new Error('Native handoff terminal confirmation is unavailable.');
            await nativeToolPort.confirmHandoffTermination(handoffCalls.map(call => call.id!));
            nativeHandoffTerminated = true;
          }
        }
      });
      if (dispatchId && nativeToolPort && streamClosed && processExited) await finish(() => onNativeSdkFinished?.());
      if (nativeToolPort && (signal?.aborted || (dispatchOutcome === 'completed' && interruptedBeforeTeardown && !nativeHandoffTerminated))) dispatchOutcome = 'cancelled';
      await finish(() => watcher.stop());
      await finish(() => queuedDelivery?.requeue());
      await finish(() => activeDelivery?.requeue());
      signal?.removeEventListener('abort', onExternalAbort);
      await finish(() => onSessionEvent?.({ kind: 'accounting', accounting: {
        ...usageTracker.getAccounting(), partial: dispatchOutcome !== 'completed' || !nativeSdkTerminal
          || !foregroundSettled || handoffCalls.length > 0 || endedByCaller || ambientTasks > 0,
      } }));
      traceMark('claude.accounted');
      if (dispatchId && onSdkRequestResult) {
        try {
          await onSdkRequestResult({ dispatchId, outcome: dispatchOutcome });
        } catch (archiveError) {
          if (isConversationDurabilityError(archiveError)) {
            if (!primaryFailure) teardownFailure ??= archiveError;
          } else {
            if (nativeToolPort) throw archiveError;
            rethrowFlowExecutionAuthorityError(archiveError);
            log.warn('Could not update Claude Agent SDK request archive', archiveError);
          }
        }
      }
      traceMark('claude.archived');
      if (claimedSpare) releaseClaudeSpare(claimedSpare);
      // Park a process for the next request of this shape while the caller
      // is busy elsewhere (for a voice turn: while the user speaks). A stopped
      // request parks nothing; a failed one does, as its next try would start
      // Claude Code anyway.
      if (warmShape && !signal?.aborted) {
        prepareClaudeSpare({
          shape: warmShape,
          sdk: { prewarm },
          makeOptions: delegates => ({
            ...queryOptions,
            abortController: delegates.abortController,
            canUseTool: delegates.canUseTool,
            hooks: { PreToolUse: [{ hooks: [delegates.preToolUse] }], PostToolBatch: [{ hooks: [delegates.postToolBatch] }],
              SessionStart: [{ hooks: [delegates.sessionStart] }] },
            ...(effectiveSdkTools.length > 0 ? { mcpServers: { [SDK_SERVER_NAME]: createSdkMcpServer({
              name: SDK_SERVER_NAME, version: '1.0.0',
              tools: effectiveSdkTools.map(definition => ({ ...definition, handler: delegates.toolHandler(definition.name) })),
            }) } } : {}),
          }),
        });
      }
      if (teardownFailure && !(primaryFailure && isConversationDurabilityError(teardownFailure))) {
        if (nativeToolPort || primaryFailure || isConversationDurabilityError(teardownFailure) || isFlowExecutionAuthorityError(teardownFailure)) throw teardownFailure;
        // Claude Code may still hold its conversation, so the next turn starts from the saved chat.
        sessionReusable = false;
        log.warn('Claude Code did not end as expected; its finished answer counts', { conversationId, nodeId, error: teardownFailure });
      }
    }

    const finalText = resultText || accumulatedText;
    // Prefer query totals; an intentional handoff falls back to observed,
    // deduplicated requests, including message_delta output counts.
    const {
      promptTokens,
      completionTokens,
      totalTokens,
      cacheReadTokens,
      cacheWriteTokens,
    } = mapSdkUsage(usageTracker.getUsage());

    // The per-tool assistant(tool_call)+tool(result) pairs, and now each turn's
    // narration text, were already recorded and streamed live as they happened
    // (see recordToolPair and the `assistant` branch above). So here we only add
    // what is NOT yet in the transcript:
    //   - a handoff tool_call (routing), with content null since the handoff
    //     turn's text — a node can legitimately answer AND hand off in one turn —
    //     already streamed above; the node's output is still `finalText` (below),
    //     which createCompletion returns separately from the transcript.
    //   - a plain-text answer ONLY when nothing streamed (e.g. the run produced
    //     no assistant text turns and only the terminal `result` carried text).
    // Re-emitting `finalText` when we already streamed it would duplicate it.
    let finalToolCalls: OpenAI.ChatCompletionMessageFunctionToolCall[] | undefined;
    if (handoffCalls.length > 0) {
      // ALL handoff calls of the routing turn, in call order (issue #156): the
      // run loop's capture turns repeated spawn calls into parallel lanes and
      // answers each id with its own tool result.
      finalToolCalls = handoffCalls.map((h) => ({
        id: h.id ?? `call_${uuidv4()}`,
        type: 'function' as const,
        function: { name: h.name, arguments: JSON.stringify(h.args) },
      }));
    }
    if (finalToolCalls) {
      // The native port already recorded each call with its answer.
      if (!nativeToolPort) recordMessage({ role: 'assistant', content: null, tool_calls: finalToolCalls });
    } else if (!streamedText && !endedByCaller) {
      recordMessage({ role: 'assistant', content: finalText || '' });
    }

    // #154 session bookkeeping + instrumentation. Runs AFTER the whole transcript
    // is recorded, so the watermark reflects EVERY message the session now holds:
    // this call's INPUT (`messages`) plus everything the SDK just generated
    // (`transcript`) — which the caller (ModelHandler) appends to the
    // conversation verbatim. The next turn's delta is therefore exactly the new
    // messages beyond this count. A handoff routes to a different node with fresh
    // context, so drop the session; a normal turn records the captured session
    // (same id when resumed with forkSession unset, a fresh id on a first run).
    // `reusableSessionAvailable` is logged as the measurement signal.
    if (sessionTracking) {
      const transcriptCheckpoint = capturedSessionId && !endedByCaller && !handoffCalls.length && !ambientTasks
        ? await captureClaudeSessionTranscript(runtime.home, capturedSessionId) : undefined;
      if (endedByCaller || handoffCalls.length > 0 || ambientTasks > 0 || !capturedSessionId || !transcriptCheckpoint || !usageTracker.getCheckpoint()
        || !sessionReusable) {
        await invalidateSession(sessionTracking.key);
      } else {
        const transcriptHistory = sessionHistoryMessages ? toApiMessages(transcript) : transcript;
        await recordSession(sessionTracking.key, {
          sessionId: capturedSessionId,
          prefixHash: sessionTracking.prefixHash,
          seenMessageCount: historyMessages.length + transcriptHistory.length,
          leadingSystemMessageCount,
          historyHash: computeHistoryHash([...historyMessages, ...transcriptHistory], leadingSystemMessageCount),
          usageCheckpoint: usageTracker.getCheckpoint(),
          transcriptCheckpoint,
        });
      }
      log.debug('Claude session usage (#154)', {
        conversationId,
        nodeId,
        sessionResume: Boolean(sessionResume),
        resumedThisTurn: Boolean(resumeSessionId),
        reusableSessionAvailable,
        capturedSession: Boolean(capturedSessionId),
        inputMessages: durableMessages.length,
        leadingSystemMessageCount,
        transcriptMessages: transcript.length,
        watermark: durableMessages.length + transcript.length,
        promptTokens,
        cacheReadTokens,
        cacheWriteTokens,
        completionTokens,
        endedByHandoff: handoffCalls.length > 0,
        endedByCaller,
      });
    }

    const completion: OpenAI.Chat.Completions.ChatCompletion = {
      id: `claude_sub_${uuidv4()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: model.name,
      choices: [
        {
          index: 0,
          finish_reason: finalToolCalls ? 'tool_calls' : 'stop',
          logprobs: null,
          message: {
            role: 'assistant',
            content: finalText || null,
            refusal: null,
            ...(finalToolCalls ? { tool_calls: finalToolCalls } : {}),
          },
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
        // Surface both cache subsets through the OpenAI-shaped neutral boundary
        // so Chat Completions, Codex, and the Agent SDK drive one token meter.
        prompt_tokens_details: {
          cached_tokens: cacheReadTokens,
          cache_write_tokens: cacheWriteTokens,
        },
      },
    };

    return { completion, transcript, contextUsage: usageTracker.getContextUsage(model.contextWindow),
      ...(nativeToolPort ? { nativeSdkTerminal: (nativeHandoffTerminated
        || (nativeSdkTerminal && !interruptedBeforeTeardown)) && !signal?.aborted } : {}) };
  }
}
