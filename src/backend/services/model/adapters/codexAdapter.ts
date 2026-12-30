import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import { refusalText } from '@/shared/utils/refusalText';
import type { ToolDecision } from '@/shared/types/approval';
import { isConversationDurabilityError } from '@/backend/execution/flow/conversationPublicationError';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import OpenAI from 'openai';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { v4 as uuidv4 } from 'uuid';
import os from 'os';
import path from 'path';
import { promises as fs } from 'fs';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createLogger } from '@/utils/logger';
import { rethrowFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { registerToolCall, releaseToolCall } from '@/backend/execution/flow/toolCancelRegistry';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { newFolder } from '@/utils/newFolder';
import { liveSessionToolIdentities } from '@/backend/execution/flow/handlers/liveToolIdentities';
import { mcpService } from '@/backend/services/mcp';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { ownerScopeForRun } from '@/backend/services/mcp/ownerScope';
import { getRunResourceSettings } from '@/backend/services/runResources';
import { captureAdapterToolResult } from '@/backend/services/runResources/capture';
import { boundToolResult } from '@/backend/services/runResources/boundToolResult';
import { withBoundedToolText } from '@/backend/services/runResources/toolResultBound';
import { splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { savedToolResult, toolResultModelText } from '@/shared/toolResultModelText';
import {
  resolveInvokedToolUiLink,
  toolCancellationReason,
} from '@/backend/mcpApps/toolUi';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp';
import { FlujoChatMessage } from '@/shared/types/chat';
import { contextCompactionStatus } from '@/shared/types/contextCompaction';
import { CompletionAdapter, CompletionInput, CompletionResult, type SteeringDelivery } from './types';
import { prepareSteeringWireMessages, steeringSource, steeringTextOfMessages, watchSteering, UncertainSteeringSubmissionError } from './liveSteering';
import { normalizeMessageInput } from './messageNormalization';
import { assertCodexTransportInput } from './codexInputCompaction';
import { startCodexToolBridge, BridgeTool } from './codexToolBridge';
import { BRIDGED_TOOL_TIMEOUT_SECONDS, callerToolNames, callerToolResultText } from './callerTools';
import { assertNativeToolPort, assertNativeToolPortModelTools } from '@/backend/execution/flow/handlers/nativeToolBroker';
import { assertNativeOriginalProcessHost, assertNativeOriginalExecutionContext } from '@/backend/execution/flow/handlers/nativeOriginalHost';
import { assertNativeCodexQualification } from './codexNativeQualification';
import { createOwnedCodexThread, nativeCodexEnvironment } from './codexOwnedThread';
import { paceToolCallArguments } from './toolArgumentPacing';
import { prepareCodexModelCatalogSnapshot } from './codexModelCatalog';
import { prepareCodexRuntimeEnvironment } from './codexRuntimeHome';
import { acquireOrdinaryCodexExecutable, readCodexRuntimeCompatibility } from './codexRuntimeUpdate';
import { createCodexAppServerThread } from './codexAppServerThread';
import { nativeCompactionCarry } from '@/backend/execution/flow/compaction/nativeCompactionCarry';
import { readCodexAllowanceAccountKey, recordCodexRateLimitUpdate } from '@/backend/services/model/allowance/codex';
import { answerCodexUserInput, answerCodexAsyncUserInput } from './codexUserInput';
import { mapCodexUsage, subtractCodexUsage, subtractKnownCodexUsage, type CodexUsageLike } from './codexUsage';
import { readCodexTokenSnapshot, type CodexTokenSnapshot } from './codexContextUsage';
import {
  codexSessionKey,
  codexSessionAccountScope,
  computeCodexPrefixHash,
  computeCodexHistoryHash,
  findReusableCodexSession,
  findForkableCodexSession,
  completedCodexCheckpoints,
  recordCodexSession,
  invalidateCodexSession,
  requestCodexSessionFork,
} from './codexSessionStore';
import { extractMediaParts, extractNativeMediaParts } from './messageUtils';
import { createRecordedAt } from './recordedAt';
import { answerOpenToolCalls } from './unknownToolAnswers';
import {
  classifyStatisticsError,
  createStatisticsEvent,
  recordStatisticsEvent,
} from '@/backend/services/statistics';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import {
  assertExecutionExtensionCurrent,
  assertExecutionModelTool,
  assertOwnerCredentialAdapterRoute,
  executionExtensionCodexProfile,
  ExecutionExtensionError,
} from '@/backend/execution/extensions';
import {
  assertRestrictedCodexProfile,
  prepareRestrictedCodexRuntimeEnvironment,
  RESTRICTED_CODEX_CONFIG,
  RESTRICTED_CODEX_THREAD_OPTIONS,
  type RestrictedCodexProfile,
} from './codexRestrictedProfile';
import { testSetting } from '@/shared/testSetting';
import { propertyOf } from '@/shared/utils/records';

const log = createLogger('backend/services/model/adapters/codexAdapter');

// Mirror of the Claude adapter's readable-name scheme: `<server>__<tool>`,
// unique, charset/length-safe. The handler closes over the real (server, tool),
// so the name only has to be stable within the run — not decodable.
const MAX_TOOL_NAME_LEN = 110;

// Fixed, short developer-level contract for the SDK integration. The flow's
// potentially-large dynamic system prompt still travels over stdin, avoiding
// Windows command-line limits; this invariant is small enough for `--config`
// and keeps Codex's own sandbox apart from the separate filesystem authority
// exposed by FLUJO's MCP bridge.
export const CODEX_FLUJO_INSTRUCTIONS =
  'FLUJO MCP tools are the authoritative interface for the operations they expose. ' +
  'Read flujo://run/ archive and image references using the FLUJO read_resource tool when offered; these are tool-managed resources, not MCP resources/list or read_mcp_resource entries. ' +
  'When filesystem__ tools are available, use them for all file operations; they run outside the Codex sandbox under FLUJO-managed roots and approvals. ' +
  'Call filesystem__get_allowed_directories before guessing roots.';

function sanitizeName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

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

function codexImageExtension(mimeType: string | undefined): string {
  switch ((mimeType || '').toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpeg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/png':
    default:
      return 'png';
  }
}

const CODEX_CONNECTION_CLOSED_MID_RESPONSE =
  'Connection closed mid-response. The response above may be incomplete.';

/** Only the SDK's precise mid-stream transport close is safe to continue. */
function isRetryableCodexConnectionClose(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return false;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes(CODEX_CONNECTION_CLOSED_MID_RESPONSE);
}

function nativeMcpFailureCategory(message: string | undefined): string {
  // Native MCP errors can contain credentials, URLs and tool arguments. Only
  // these fixed categories may leave this classifier; never log the message.
  const text = (typeof message === 'string' ? message : '').slice(0, 4096).toLowerCase();
  if (/\btimeout\b|\btimed out\b/.test(text)) return 'timeout';
  if (/\b401\b|\bunauthorized\b/.test(text)) return 'authentication';
  if (/\b403\b|\bforbidden\b/.test(text)) return 'authorization';
  if (/\b429\b|\brate limit\b/.test(text)) return 'rate_limit';
  if (/\bconnection (?:closed|refused|reset)\b|\btransport error\b/.test(text)) return 'network';
  if (/\bmcp error:\s*-3260[02]\b|\binvalid (?:arguments|params)\b/.test(text)) return 'validation';
  return 'unknown';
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
 * Codex adapter — drives OpenAI's `codex` CLI through the Codex SDK
 * (`@openai/codex-sdk`, which bundles the CLI). Authentication is either an
 * OpenAI API key in the model's API Key field (passed to the SDK, which injects
 * it as CODEX_API_KEY into the subprocess) or — when the key is left empty —
 * the machine's ChatGPT-plan login from `codex login` (~/.codex/auth.json).
 *
 * Modeled on ClaudeSubscriptionAdapter (issue #301): tool calling is agentic.
 * FLUJO's tools are re-exposed to the CLI as a per-run loopback streamable-HTTP
 * MCP server (see codexToolBridge — the Codex SDK has no in-process MCP seam),
 * whose handlers dispatch to `mcpService` so every call executes AND is
 * observed inside FLUJO. Each captured assistant/tool message is BOTH streamed
 * live (via `onTranscriptMessage`) AND collected into the returned `transcript`.
 * Handoff tools are exposed too, with the same spawn-with-brief semantics as
 * the Claude path (issue #156): every handoff call of the routing turn is
 * surfaced as a tool_call so FLUJO's edge routing fires.
 *
 * The approval gate (`requestToolApproval`) is enforced INSIDE the bridge
 * handlers, before dispatch — the Codex SDK has no canUseTool equivalent.
 *
 * Disable Codex's default shell tool with `features.shell_tool = false`. A
 * complete internal-tool allowlist is not available in the SDK. The thread
 * runs in a stable neutral runtime directory, while the loopback MCP bridge is
 * hosted by FLUJO's Node process so its filesystem tools retain their own
 * FLUJO authorization.
 * `approvalPolicy: 'never'` keeps the CLI from blocking on interactive
 * shell approval prompts it has no way to deliver. The SDK subprocess also
 * receives a FLUJO-managed CODEX_HOME so personal MCP servers and plugins do
 * not become undeclared tools in a flow run.
 *
 * Like the Claude adapter, `temperature`/`maxTokens` are not applicable (the
 * CLI owns sampling), and `maxTurns` has no SDK knob — the run is bounded by
 * Codex's own turn management. Full-history nodes reuse the SDK thread per
 * `(conversationId, nodeId)` and send only messages beyond its watermark;
 * scoped views and prefix/history divergence fall back to a fresh full flatten.
 */
export class CodexAdapter implements CompletionAdapter {
  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    const harnessExecution = getHarnessExecution();
    assertOwnerCredentialAdapterRoute(input.model, 'codex-cli');
    const invocationStartedAt = Date.now();
    const {
      model,
      apiKey,
      messages,
      tools,
      toolNameMap,
      localToolExecutors,
      shouldEndAgenticTurn,
      requestToolApproval,
      onTranscriptMessage,
      onModelDelta,
      onToolProgress,
      signal,
      beforeToolDispatch,
      executionExtensionContext,
      authorizePersonaCoreMcp,
      afterToolDispatch,
      commitDurableMutation,
      conversationId,
      runId,
      nodeId,
      runResourceMarkers,
      toolResults,
      sessionResume,
      codexSession,
      onCodexSessionChange,
      onSdkRequest,
      onSdkRequestResult,
      onNativeSdkLive,
      onNativeSdkFinished,
      nativeToolPort,
      nativeOriginalProcessHost,
      clientToolRelay,
    } = input;
    const callerNames = nativeToolPort ? new Set<string>() : callerToolNames({ tools, toolNameMap, localToolExecutors, clientToolRelay });
    // API-key models can select an OpenAI-compatible endpoint. Subscription
    // credentials continue to use the managed ChatGPT route.
    const apiBaseUrl = apiKey ? model.baseUrl?.trim() || undefined : undefined;
    if (nativeOriginalProcessHost) {
      assertNativeOriginalProcessHost(nativeOriginalProcessHost);
      assertNativeOriginalExecutionContext(nativeOriginalProcessHost, executionExtensionContext);
      if (executionExtensionContext) {
        if (!nativeToolPort || apiKey) throw new Error('Native Codex Worker Original requires its keyless owned broker.');
        assertNativeCodexQualification(nativeOriginalProcessHost.codexProfile);
      }
    }
    if (nativeToolPort) {
      assertNativeToolPort(nativeToolPort);
      if (!onSdkRequest || !onSdkRequestResult) throw new Error('Native Codex broker requires a durable SDK dispatch receipt.');
      if ((executionExtensionContext && !nativeOriginalProcessHost) || toolNameMap || localToolExecutors || requestToolApproval || sessionResume
        || input.steering || input.consumeSteeringMessages || codexSession || onCodexSessionChange) {
        throw new Error('Native Codex broker cannot use host tool facilities or session resume.');
      }
    }
    let privateCodexPath: string | undefined;
    let privateCodexProfile: RestrictedCodexProfile | undefined;
    if (executionExtensionContext || nativeOriginalProcessHost?.codexProfile) {
      if (executionExtensionContext) await assertExecutionExtensionCurrent(executionExtensionContext, { conversationId, runId });
      if (localToolExecutors !== undefined) {
        throw new ExecutionExtensionError('execution_local_tools_forbidden');
      }
      const profile = nativeOriginalProcessHost?.codexProfile ?? (executionExtensionContext
        ? await executionExtensionCodexProfile(executionExtensionContext) : undefined);
      if (!profile || apiKey || requestToolApproval) {
        throw new ExecutionExtensionError('execution_model_adapter_forbidden');
      }
      privateCodexProfile = Object.freeze({ ...profile });
      privateCodexPath = await assertRestrictedCodexProfile(privateCodexProfile, model.name);
      // Validate the complete offered bridge before starting the CLI. A private
      // profile cannot add local executors or borrow a different server's tools.
      if (executionExtensionContext && nativeToolPort) {
        await assertNativeToolPortModelTools(nativeToolPort, executionExtensionContext);
      } else {
        for (const tool of tools ?? []) {
          if (tool.type !== 'function') continue;
          if (executionExtensionContext) await assertExecutionModelTool(executionExtensionContext, tool.function.name,
            toolNameMap?.[tool.function.name]);
        }
      }
    }
    // Lazy-load the Codex SDK: ESM-only, so a module-scope import would break
    // the CommonJS Jest transform for every module referencing the adapter
    // factory (same reason the Agent SDK is imported lazily).
    const fullInput = normalizeMessageInput(messages, runResourceMarkers);
    const { systemPrompt } = fullInput;

    const abortController = new AbortController();
    let endedByCaller = false;
    const endedToolResult = (): CallToolResult => ({
      content: [{ type: 'text', text: 'This agentic turn has ended; no further tools may run.' }],
      isError: true,
    });
    const onExternalAbort = () => abortController.abort();
    if (signal?.aborted) {
      abortController.abort();
    } else {
      signal?.addEventListener('abort', onExternalAbort, { once: true });
    }

    // Transcript recording — identical contract to the Claude adapter: stable
    // ids, streamed live as produced, returned for persistence.
    const transcript: FlujoChatMessage[] = [];
    const unansweredTools = new Set<string>();
    const nextMessageTime = createRecordedAt();
    // Codex item ids (for example `item_0`) are only unique within one SDK
    // turn. A Flow can invoke this adapter many times in the same conversation,
    // so using the raw item id as the durable chat-message id makes later turns
    // overwrite earlier streamed messages and gives React duplicate keys.
    // Namespace every item with this adapter invocation while keeping the id
    // stable across item.started/updated/completed events for reconciliation.
    const streamMessageNamespace = `${Date.now()}_${uuidv4()}`;
    const getStreamMessageId = (itemId: string): string =>
      `stream_codex_${streamMessageNamespace}_${itemId}`;
    const recordMessage = (msg: TranscriptMessage, id = `m_${uuidv4()}`): void => {
      const full = { ...msg, id, timestamp: nextMessageTime() } as FlujoChatMessage;
      transcript.push(full);
      onTranscriptMessage?.(full);
    };
    const recordSteeringMessage = (message: FlujoChatMessage): void => {
      // Preserve the id chosen by the inject route so the durable/live copy
      // reconciles the optimistic user bubble.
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
    // Issue #337: the Codex SDK only surfaces a tool call once its arguments are
    // complete, so replay them as paced name-first deltas under the SAME message
    // id the durable transcript message will use. The streamed draft therefore
    // fills in visibly and is then reconciled (not duplicated) by the durable
    // message. Presentation only — approval and execution keep using `argsJson`.
    const streamToolCall = async (
      ti: Pick<ToolInteraction, 'id' | 'name' | 'argsJson'>,
      requestSignal?: AbortSignal,
    ): Promise<void> => {
      requestSignal?.throwIfAborted();
      ensureToolCallCancel(ti.id);
      // Reserve the tool boundary before paced argument projection yields.
      unansweredTools.add(ti.id);
      const messageId = getStreamMessageId(`toolcall_${ti.id}`);
      try { await paceToolCallArguments({
        messageId,
        callId: ti.id,
        name: ti.name,
        argsJson: ti.argsJson,
        onModelDelta,
        signal: requestSignal,
      }); } finally { recordToolCall(ti, messageId); }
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
    const recordToolPair = (ti: ToolInteraction & { failed: boolean }): void => {
      recordToolCall(ti);
      recordToolResult(ti);
    };

    // Spawn-with-brief bookkeeping (issue #156), mirroring the Claude adapter.
    const handoffCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
    let endSpawning = false;

    // Approval gate, applied inside every bridge handler before dispatch. The
    // caller has already recorded the assistant(tool_call), so a pending card is
    // visible while approval is open. On rejection only the terminal tool result
    // is appended here (the tool never runs).
    const gate = async (
      callId: string,
      name: string,
      offeredAs: string,
      args: Record<string, unknown>,
      resolveRejectedUi?: (reason: string) => Promise<ToolUi | undefined>,
      requestSignal?: AbortSignal,
    ): Promise<CallToolResult | null> => {
      requestSignal?.throwIfAborted();
      if (!requestToolApproval) return null;
      let decision: ToolDecision;
      try {
        decision = await requestToolApproval({ id: callId, name, offeredAs, args, programSignal: requestSignal });
        requestSignal?.throwIfAborted();
      } catch (error) {
        if (requestSignal?.aborted) recordToolResult({ id: callId,
          failed: true, resultContent: 'The user input request ended before approval; no answer was submitted.' });
        throw error;
      }
      if (decision.approved) return null;
      const rejectionText = refusalText(decision.said);
      const ui = await resolveRejectedUi?.(rejectionText);
      recordToolResult({
        id: callId,
        resultContent: rejectionText,
        failed: true,
        ...(ui ? { ui } : {}),
      });
      return { content: [{ type: 'text', text: rejectionText }], isError: true };
    };

    // Build the bridge tools from the node's bound tools. MCP tools dispatch to
    // mcpService; handoff tools record the handoff; caller-defined local tools
    // dispatch to their executor. Every other tool belongs to whoever asked and
    // goes to them through clientToolRelay.
    const usedNames = new Set<string>(callerNames);
    const toolIdentities = liveSessionToolIdentities(toolNameMap, executionExtensionContext ? 'protected' : { conversationId, signal: abortController.signal });
    const bridgeTools: BridgeTool[] = (nativeToolPort ? [] : tools ?? [])
      .filter(t => t.type === 'function')
      .map((t): BridgeTool => {
        const fnName = t.function.name;
        const handoff = isHandoffToolName(fnName);
        const decoded = toolNameMap?.[fnName];
        const localExec = localToolExecutors?.[fnName];
        const inputSchema = t.function.parameters as Record<string, unknown> | undefined;
        const description = t.function.description ?? '';

        if (callerNames.has(fnName)) {
          // The caller runs this tool under its own approvals; FLUJO hands the
          // call over and waits for the result in this same live turn.
          return {
            name: fnName,
            description,
            inputSchema,
            handler: async (args, _requestIdentity, requestSignal) => {
              requestSignal?.throwIfAborted();
              if (shouldEndAgenticTurn?.()) return endedToolResult();
              const callId = `call_${uuidv4()}`;
              const argsJson = JSON.stringify(args ?? {});
              await streamToolCall({ id: callId, name: fnName, argsJson }, requestSignal);
              const callSignal = requestSignal ? AbortSignal.any([requestSignal, abortController.signal]) : abortController.signal;
              const result = await clientToolRelay!.call({ name: fnName, arguments: argsJson, providerCallId: callId }, callSignal);
              callSignal.throwIfAborted();
              recordToolResult({ id: callId, resultContent: callerToolResultText(result), failed: result.isError === true });
              return result;
            },
          };
        }

        if (handoff) {
          const spawnable = !!(inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.task;
          return {
            name: fnName, // exact name so FLUJO's handoff_to_<nodeId> routing matches
            description,
            inputSchema,
            handler: async (args) => {
              if (shouldEndAgenticTurn?.()) return endedToolResult();
              if (executionExtensionContext) {
                await assertExecutionModelTool(executionExtensionContext, fnName, decoded);
              }
              await beforeToolDispatch?.();
              const toolStartedAt = Date.now();
              handoffCalls.push({ name: fnName, args: args ?? {} });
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
              log.debug('Codex requested handoff', { tool: fnName, callIndex: handoffCalls.length, spawnable });
              // Do NOT abort here — return cleanly so the CLI's tool round-trip
              // completes; the event loop ends the run at the next streamed
              // event (plain handoff) or when the model stops calling (spawn).
              if (!spawnable) {
                endSpawning = true;
                return { content: [{ type: 'text', text: 'Handing off.' }] };
              }
              return {
                content: [{
                  type: 'text',
                  text: 'Worker spawned for this task. Call this tool again right now to spawn another parallel worker (one call per task). When you stop calling it, all spawned workers run concurrently and their merged results come back.',
                }],
              };
            },
          };
        }

        if (localExec) {
          return {
            name: fnName,
            description,
            inputSchema,
            handler: async (args, _requestIdentity, requestSignal) => {
              requestSignal?.throwIfAborted();
              if (shouldEndAgenticTurn?.()) return endedToolResult();
              if (executionExtensionContext) {
                await assertExecutionModelTool(executionExtensionContext, fnName, decoded);
              }
              const callId = `call_${uuidv4()}`;
              const argsJson = JSON.stringify(args ?? {});
              try {
                // The bridge receives a call only after Codex has assembled its
                // arguments. Surface it immediately, before approval or execution,
                // so the existing UI renders a live pending tool card whose
                // arguments stream in (#337) instead of appearing all at once.
                await streamToolCall({ id: callId, name: fnName, argsJson }, requestSignal);
                const denied = await gate(callId, fnName, fnName, args ?? {}, undefined, requestSignal);
                if (denied) return denied;
                await beforeToolDispatch?.(callId);
                requestSignal?.throwIfAborted();
                log.debug('Codex local tool call', { tool: fnName });
                const toolStartedAt = Date.now();
                let resultContent: string;
                let localMedia: CallToolResult['content'] = [];
                let isError = false;
                let failed = false;
                const perCallController = ensureToolCallCancel(callId);
                const localSignal = perCallController && requestSignal
                  ? AbortSignal.any([requestSignal, perCallController.signal])
                  : (perCallController?.signal ?? requestSignal);
                try {
                  const localResult = await localExec(args ?? {}, { signal: localSignal, toolCallId: callId });
                  const split = splitToolResultMedia(localResult as CallToolResult);
                  localMedia = split.mediaItems;
                  failed = split.textResult?.isError === true;
                  resultContent = savedToolResult(split.textResult);
                } catch (err) {
                  if ((err as { code?: unknown })?.code === 'flow_execution_authority_lost') throw err;
                  resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
                  isError = true;
                  failed = true;
                } finally {
                  clearToolCallCancel(callId);
                }
                requestSignal?.throwIfAborted();
                recordToolResult({ id: callId, resultContent, failed, media: extractNativeMediaParts(localMedia) });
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
              } catch (error) {
                if (requestSignal?.aborted && unansweredTools.has(callId)) recordToolResult({ id: callId,
                  failed: true, resultContent: 'The user input request ended before completion; no answer was submitted.' });
                throw error;
              }
            },
          };
        }

        const {
          server,
          tool: originalTool,
          timeout,
          nodeId: callerNodeId,
          annotations,
          uiResourceUri,
          presetArgs,
          context,
        } = decoded!;
        const readableName = buildReadableName(server, originalTool, usedNames);
        return {
          name: readableName,
          description,
          inputSchema,
          ...(annotations ? { annotations } : {}),
          handler: async (args, _requestIdentity, requestSignal) => {
            if (shouldEndAgenticTurn?.()) return endedToolResult();
            if (executionExtensionContext) {
              await assertExecutionModelTool(executionExtensionContext, fnName, decoded);
            }
            // A cancelled run, or Codex dropping this call, ends its approval wait.
            const callSignal = requestSignal ? AbortSignal.any([abortController.signal, requestSignal]) : abortController.signal;
            const callId = `call_${uuidv4()}`;
            const argsJson = JSON.stringify(args ?? {});
            // Emit before the approval gate and mcpService call. Large/slow tools
            // therefore appear in chat as pending as soon as the MCP request
            // reaches FLUJO instead of after their result is available, with the
            // arguments paced into the card while they are still being read (#337).
            try { await streamToolCall({ id: callId, name: readableName, argsJson }, callSignal); } catch (error) {
              if (callSignal.aborted && unansweredTools.has(callId)) recordToolResult({ id: callId,
                failed: true, resultContent: 'The run ended before this tool call started; it did not run.' });
              throw error;
            }
            const effectiveArgs = await applyPresetArguments(args ?? {}, presetArgs, context);
            const denied = await gate(
              callId,
              readableName,
              fnName,
              args ?? {},
              async (reason) => {
                const link = await resolveInvokedToolUiLink(
                  server,
                  originalTool,
                  uiResourceUri,
                  undefined,
                  args ?? {},
                );
                return link
                  ? { ...link, cancelledReason: reason, isError: true }
                  : undefined;
              },
              callSignal,
            );
            if (denied) return denied;
            await beforeToolDispatch?.(callId);
            await authorizePersonaCoreMcp?.(server, callerNodeId);
            // Approval may outlive the MCP client that advertised this schema.
            // Check after every asynchronous gate at the final dispatch
            // boundary, before touching a re-registered tool.
            const freshness = await toolIdentities.check(fnName);
            if (!freshness.ok) {
              recordToolResult({ id: callId, resultContent: freshness.reason, failed: true });
              return { content: [{ type: 'text', text: freshness.reason }], isError: true };
            }
            log.debug('Codex tool call', { server, tool: originalTool, exposedAs: readableName });
            const toolStartedAt = Date.now();
            const perCallController = ensureToolCallCancel(callId);
            const mcpCallSignal = perCallController
              ? AbortSignal.any([callSignal, perCallController.signal])
              : callSignal;
            let result: Awaited<ReturnType<typeof mcpService.callTool>>;
            try {
              result = await withToolCallOfRun({ toolCallId: callId, conversationId, runId, ...(nodeId ? { node: { nodeId } } : {}) }, () => mcpService.callTool(
                freshness.tool.server,
                originalTool,
                effectiveArgs,
                timeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
                onToolProgress
                  ? (progress) => onToolProgress({
                      toolCallId: callId,
                      name: readableName,
                      progress: progress.progress,
                      total: progress.total,
                      message: progress.message,
                    })
                  : undefined,
                callerNodeId,
                mcpCallSignal,
                'model',
                // Issue #413: the self-orchestrating adapters must derive the SAME
                // run owner key as the normal ModelHandler path. Without it a
                // Codex-driven Bash session landed under `caller:<nodeId>` and was
                // never released when the run ended.
                ownerScopeForRun({ runId, conversationId }),
                conversationId ? { conversationId } : undefined,
                ...(executionExtensionContext ? [executionExtensionContext] as const : [] as const),
              ));
            } finally {
              clearToolCallCancel(callId);
            }
            if (executionExtensionContext) {
              await assertExecutionExtensionCurrent(executionExtensionContext, { conversationId, runId });
            }
            await afterToolDispatch?.();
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
                const bound = async () => {
                  try {
                    const settings = await getRunResourceSettings();
                    return await boundToolResult({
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
                  } catch (err) {
                    log.warn('boundToolResult failed on Codex path; keeping full result', err);
                    return null;
                  }
                };
                const bounded = commitDurableMutation
                  ? await commitDurableMutation(bound)
                  : await bound();
                if (bounded?.spilled) {
                  resultContent = bounded.content;
                  callResult = withBoundedToolText(effectiveResult, liveMediaItems, bounded.content);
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
          },
        };
      });
    const recordedNativeCalls = new Set<string>();
    const recordedNativeResults = new Set<string>();
    const effectiveBridgeTools: BridgeTool[] = nativeToolPort
      ? nativeToolPort.advertised.map(advertised => ({
          name: advertised.name,
          description: advertised.description,
          inputSchema: advertised.inputSchema,
          annotations: advertised.annotations,
          handler: async (args, requestIdentity) => {
            try {
              if (!requestIdentity) throw new Error('Native Codex tool lacks a stable model callback identity.');
              const capturedArgs = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
              if (!recordedNativeCalls.has(requestIdentity)) {
                recordToolCall({ id: requestIdentity, name: advertised.name, argsJson: JSON.stringify(capturedArgs) });
                recordedNativeCalls.add(requestIdentity);
              }
              const dispatched = await nativeToolPort.dispatch({
                toolInvocationId: requestIdentity, name: advertised.name, args: capturedArgs,
                signal: abortController.signal,
              });
              if (!recordedNativeResults.has(requestIdentity)) {
                if (dispatched.kind === 'handoff' && !dispatched.result.isError) {
                  handoffCalls.push({ id: requestIdentity, name: advertised.name, args: capturedArgs });
                  if (!(advertised.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.task) {
                    endSpawning = true;
                  }
                }
                recordToolResult({ id: requestIdentity, resultContent: dispatched.transcriptText, failed: dispatched.result.isError === true });
                recordedNativeResults.add(requestIdentity);
                if (dispatched.kind === 'handoff' && !dispatched.result.isError) {
                  await nativeOriginalProcessHost!.requestHandoffTermination(nativeToolPort.invocationId);
                }
              }
              return dispatched.result;
            } catch (error) {
              nativeToolPort.cancel();
              abortController.abort();
              throw error;
            }
          },
        }))
      : bridgeTools;

    // Reuse full-history sessions or fork a verified completed native prefix.
    // Incompatible/scoped/unproven history still takes the fresh/full path.
    const sessionRegistryKey =
      !nativeToolPort && !executionExtensionContext && conversationId && nodeId ? codexSessionKey(conversationId, nodeId) : undefined;
    if (!sessionResume && sessionRegistryKey) {
      // Scoped/isolated history cannot be reconciled with a previously persisted
      // full-history thread. Drop it now so a later full-history turn never
      // resumes across this divergence.
      invalidateCodexSession(sessionRegistryKey);
      onCodexSessionChange?.(undefined);
    }
    const configuration = {
      adapter: model.adapter ?? 'codex-cli',
      provider: model.provider ?? 'openai',
      model: model.name,
      reasoningEffort: model.reasoningEffort,
      ...(apiKey ? { baseUrl: apiBaseUrl ?? 'https://api.openai.com/v1' } : {}),
      accountScope: '', runtimeIdentity: '', serviceTier: model.serviceTier ?? 'default',
      workingDirectory: '', developerInstructions: CODEX_FLUJO_INSTRUCTIONS,
    };
    let sessionTracking: { key: string; configuration: typeof configuration; prefixHash: string } | undefined;
    let resumeThreadId: string | undefined;
    let normalizedInput = fullInput;
    let inputSystemPrompt = systemPrompt;
    const ordinaryThreadPath = !nativeToolPort && !executionExtensionContext && !nativeOriginalProcessHost && !apiKey
      && testSetting('FLUJO_CODEX_APP_SERVER') !== '0';
    const sdkFallbackPath = !nativeToolPort && !executionExtensionContext && !nativeOriginalProcessHost && !ordinaryThreadPath;
    if (ordinaryThreadPath) configuration.developerInstructions +=
      '\nWhen calling FLUJO MCP tools from code-mode exec, capture the result and emit the relevant returned content with text(...) or image(...) for image blocks. Put that emission after await in the same exec script, including calls that yield and resume with wait. Use the emitted result to produce the requested final response.';
    const ordinaryQuestion = ordinaryThreadPath ? bridgeTools.find(tool => tool.name === 'question') : undefined;
    if (ordinaryQuestion) configuration.developerInstructions +=
      '\nFLUJO enables request_user_input and request_user_input_async for short user questions through the same flow question policy and approval gate as the question tool. After asking, end your turn; FLUJO will deliver the actual user response. Do not use clock or collaboration tools to wait for an answer.';
    // Flattened history → Codex stdin input. Keep the dynamic system prompt out of
    // Codex SDK config: the SDK serializes config values into CLI arguments,
    // which can exceed Windows' command-line limit for flow-generation prompts.
    // Base64 images alone use an ephemeral scratch directory; ordinary turns use
    // the stable neutral runtime cwd prepared below.
    const tempFiles: string[] = [];
    let scratchDir: string | undefined;
    const ensureScratchDir = async (): Promise<string> => {
      if (!scratchDir) scratchDir = await newFolder(path.join(os.tmpdir(), 'flujo-codex-'));
      return scratchDir;
    };

    type CodexInputItem = { type: 'text'; text: string } | { type: 'local_image'; path: string };
    const inputItems: CodexInputItem[] = [];
    const appendCodexImages = async (
      images: ReturnType<typeof normalizeMessageInput>['images'],
      target: CodexInputItem[],
    ): Promise<void> => {
      for (const image of images) {
        if (image.base64) {
          const dir = await ensureScratchDir();
          const ext = codexImageExtension(image.mimeType);
          const file = path.join(dir, `img_${tempFiles.length}.${ext}`);
          await fs.writeFile(file, Buffer.from(image.base64, 'base64'));
          tempFiles.push(file);
          target.push({ type: 'local_image', path: file });
        } else {
          target.push({ type: 'text', text: `[image: ${image.url}]` });
        }
      }
    };
    const buildCodexSteeringPrompt = async (batch: SteeringDelivery): Promise<string | CodexInputItem[]> => {
      const steeredWire = await prepareSteeringWireMessages(batch, {
        model,
        conversationId,
        nodeId,
        commitDurableMutation,
      });
      const text = steeringTextOfMessages(steeredWire);
      const normalizedSteer = normalizeMessageInput(steeredWire, runResourceMarkers);
      if (normalizedSteer.images.length === 0) return text;
      const items: CodexInputItem[] = text ? [{ type: 'text', text }] : [];
      await appendCodexImages(normalizedSteer.images, items);
      return items;
    };
    let bridge: Awaited<ReturnType<typeof startCodexToolBridge>> | undefined;
    let resultText = '';
    let usage: CodexUsageLike | undefined;
    let unknownResumedSdkUsage = Boolean(sdkFallbackPath && resumeThreadId);
    let streamedText = false;
    let failure: Error | undefined;
    let completedTurn = false;
    let capturedThreadId = resumeThreadId;
    let runtimeHome: string | undefined;
    let baselineSnapshot: CodexTokenSnapshot | undefined;
    let protocolBaseline: CodexUsageLike | undefined;
    let protocolTotal: CodexUsageLike | undefined;
    let sdkTotalUsage: CodexUsageLike | undefined;
    let sessionCleared = false;
    let forkCandidate: ReturnType<typeof findForkableCodexSession>;
    let sessionBefore: ReturnType<typeof findReusableCodexSession>;
    let unknownForkUsage = false;
    let ordinaryThread: ReturnType<typeof createCodexAppServerThread> | undefined;
    let allowanceAccount: Promise<string | undefined> | undefined;
    let ordinarySessionCompatible = true;
    let contextUsage: CompletionResult['contextUsage'] = null;
    let privateRuntimeCleanup: (() => Promise<void>) | undefined;
    let modelCatalogCleanup: (() => Promise<void>) | undefined;
    let codexLeaseCleanup: (() => Promise<void>) | undefined;

    try {
      if (effectiveBridgeTools.length > 0) {
        bridge = await startCodexToolBridge(effectiveBridgeTools, CODEX_FLUJO_INSTRUCTIONS, Boolean(nativeToolPort), Boolean(nativeOriginalProcessHost));
      }

      const ordinaryCodex = executionExtensionContext || nativeOriginalProcessHost || nativeToolPort
        ? undefined : await acquireOrdinaryCodexExecutable();
      codexLeaseCleanup = ordinaryCodex?.release;
      const codexExecutable = privateCodexPath ?? ordinaryCodex?.executable;
      const ordinaryModelCatalog = executionExtensionContext || nativeOriginalProcessHost?.codexProfile
        ? undefined
        : await prepareCodexModelCatalogSnapshot(abortController.signal, codexExecutable);
      modelCatalogCleanup = ordinaryModelCatalog?.cleanup;
      const restrictedRuntime = executionExtensionContext
        ? await prepareRestrictedCodexRuntimeEnvironment(privateCodexProfile!)
        : undefined;
      const runtime = restrictedRuntime ?? await prepareCodexRuntimeEnvironment(!apiKey);
      privateRuntimeCleanup = restrictedRuntime?.cleanup;
      runtimeHome = runtime.home;
      const modelCatalogPath = executionExtensionContext
        ? restrictedRuntime?.modelCatalogPath
        : ordinaryModelCatalog?.path;
      if (executionExtensionContext && !modelCatalogPath) {
        throw new ExecutionExtensionError('execution_model_catalog_required');
      }
      if (sessionResume && sessionRegistryKey) {
        configuration.accountScope = await codexSessionAccountScope(apiKey);
        configuration.runtimeIdentity = JSON.stringify({ transport: ordinaryThreadPath ? 'app-server' : 'sdk-exec',
          ...(ordinaryThreadPath ? { toolPolicy: 'flujo-ordinary-tools-v3' } : {}),
          ...(await readCodexRuntimeCompatibility(codexExecutable)) });
        configuration.workingDirectory = runtime.workingDirectory;
      }
      const ephemeralTailCount = Math.min(messages.length, Math.max(0, Math.floor(input.ephemeralTailCount ?? 0)));
      const durableMessages = ephemeralTailCount > 0 ? messages.slice(0, -ephemeralTailCount) : messages;
      const ephemeralTail = ephemeralTailCount > 0 ? messages.slice(-ephemeralTailCount) : [];
      const historyMessages = input.sessionHistoryMessages ?? durableMessages;
      sessionTracking =
        sessionRegistryKey && sessionResume
          ? {
              key: sessionRegistryKey!,
              configuration,
              prefixHash: computeCodexPrefixHash(configuration, systemPrompt, effectiveBridgeTools),
            }
          : undefined;
      if (sessionTracking && historyMessages.length === durableMessages.length) {
        const reusable = findReusableCodexSession(
          sessionTracking.key,
          sessionTracking.prefixHash,
          historyMessages,
          codexSession,
        );
      if (reusable && (!ordinaryThreadPath || reusable.totalUsage) && durableMessages.length > reusable.seenMessageCount) {
          const delta = normalizeMessageInput(
            [...durableMessages.slice(reusable.seenMessageCount), ...ephemeralTail],
            runResourceMarkers,
          );
          if (delta.text.length > 0 || delta.images.length > 0) {
            sessionBefore = reusable;
            resumeThreadId = reusable.threadId;
            normalizedInput = delta;
            // The original system prompt is already in the persisted Codex thread.
            inputSystemPrompt = undefined;
            log.debug('Codex resuming compatible thread', {
              conversationId,
              nodeId,
              threadId: resumeThreadId,
              seenMessageCount: reusable.seenMessageCount,
              deltaMessages: durableMessages.length - reusable.seenMessageCount,
            });
          }
        }
        if (!resumeThreadId && ordinaryThreadPath) {
          const candidate = findForkableCodexSession(sessionTracking.key, sessionTracking.prefixHash, historyMessages, codexSession);
          if (candidate) {
            const delta = normalizeMessageInput([...durableMessages.slice(candidate.checkpoint.seenMessageCount), ...ephemeralTail], runResourceMarkers);
            if (delta.text.length || delta.images.length) {
              forkCandidate = candidate;
              sessionBefore = candidate.session;
              protocolBaseline = candidate.checkpoint.totalUsage;
              unknownForkUsage = true;
              normalizedInput = delta;
              inputSystemPrompt = undefined;
            }
          }
        }
      }

      if (inputSystemPrompt && !ordinaryThreadPath) {
        inputItems.push({
          type: 'text',
          text: `<system_instructions>\n${inputSystemPrompt}\n</system_instructions>`,
        });
      }
      if (normalizedInput.text) {
        inputItems.push({ type: 'text', text: normalizedInput.text });
      }
      await appendCodexImages(normalizedInput.images, inputItems);

      for (const message of messages) {
        if (message.role !== 'user') continue;
        for (const media of extractMediaParts(message.content)) {
          if (media.type !== 'file' || media.mimeType !== 'application/pdf') continue;
          inputItems.push({
            type: 'text',
            text: '[PDF document attachment supplied; this Codex SDK version cannot attach non-image files.]',
          });
        }
      }

      capturedThreadId = resumeThreadId;
      assertCodexTransportInput([
        ...inputItems.map(item => item.type === 'text' ? item.text : item.path),
        // App-server instructions are supplied separately from the turn items.
        ...(ordinaryThreadPath ? [configuration.developerInstructions, systemPrompt ?? ''] : []),
      ]);
      if (resumeThreadId) {
        if (ordinaryThreadPath) protocolBaseline = codexSession?.totalUsage
          ?? findReusableCodexSession(sessionTracking!.key, sessionTracking!.prefixHash, historyMessages)?.totalUsage;
        else baselineSnapshot = await readCodexTokenSnapshot(runtime.home, resumeThreadId);
      }
      const config = {
        // A compatible Responses endpoint need not implement Codex's WebSocket
        // transport. Select an explicit HTTP provider instead of repeatedly
        // attempting an OpenAI WebSocket handshake before falling back.
        ...(apiBaseUrl ? {
          model_provider: 'flujo_api',
          model_providers: { flujo_api: {
            name: 'FLUJO API', base_url: apiBaseUrl, env_key: 'CODEX_API_KEY',
            wire_api: 'responses', requires_openai_auth: false, supports_websockets: false,
          } },
        } : {}),
        // A user's Codex app/CLI Fast-mode preference is global. Do not let a
        // personal `service_tier = "priority"` leak into FLUJO when its selected
        // model (for example gpt-5.4-mini) does not advertise that tier: the CLI
        // completes the turn but exits non-zero after printing the warning.
        service_tier: model.serviceTier ?? 'default',
        developer_instructions: CODEX_FLUJO_INSTRUCTIONS,
        // Codex runs in a folder of FLUJO's own. Its notes name that folder and its
        // skills there; the person's folder comes with the message (messageClock.ts).
        include_environment_context: false,
        skills: { include_instructions: false },
        ...(ordinaryThreadPath ? { web_search: 'disabled' } : {}),
        ...(ordinaryThreadPath ? { tools: {
          experimental_request_user_input: { enabled: Boolean(ordinaryQuestion) } } } : {}),
        // Do not expose Codex's built-in shell. FLUJO filesystem operations
        // must go through the bridged MCP tools so they remain observable and
        // subject to FLUJO's approval setting.
        features: {
          shell_tool: false,
          // Current CodeModeOnly models need the computational host to call
          // the offered MCP tools. Native shell/agents/apps remain disabled.
          ...(ordinaryThreadPath ? { ...RESTRICTED_CODEX_CONFIG.features,
            code_mode_host: true,
            default_mode_request_user_input: Boolean(ordinaryQuestion) } : {}),
        },
        ...(executionExtensionContext || nativeToolPort || getHarnessExecution() ? RESTRICTED_CODEX_CONFIG : {}),
        // CodeModeOnly models need the computational bridge to access recorded FLUJO tools.
        ...(harnessExecution && ordinaryThreadPath ? { features: { ...RESTRICTED_CODEX_CONFIG.features, code_mode_host: true } } : {}),
        ...(modelCatalogPath ? { model_catalog_json: modelCatalogPath } : {}),
        ...(bridge
          ? {
              mcp_servers: {
                flujo: {
                  url: bridge.url,
                  // Codex's MCP approval layer cannot delegate a prompt through
                  // the TypeScript SDK. Let the call reach the bridge; FLUJO's
                  // requestToolApproval gate remains authoritative in-handler.
                  default_tools_approval_mode: 'approve',
                  tool_timeout_sec: BRIDGED_TOOL_TIMEOUT_SECONDS,
                },
              },
            }
          : {}),
      };
      if (abortController.signal.aborted) throw new Error('Codex run cancelled by user.');
      const codex = nativeOriginalProcessHost || ordinaryThreadPath ? undefined : new (await import('@openai/codex-sdk')).Codex({
        ...(apiKey ? { apiKey } : {}), // empty ⇒ ChatGPT-plan login from `codex login`
        ...(apiBaseUrl ? { baseUrl: apiBaseUrl } : {}),
        ...(codexExecutable ? { codexPathOverride: codexExecutable } : {}),
        ...(restrictedRuntime ? { configOverrides: restrictedRuntime.configOverrides } : {}),
        env: runtime.env,
        ...(Object.keys(config).length > 0 ? { config } : {}),
      });

      const codexEffort = model.reasoningEffort
        && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(model.reasoningEffort)
        ? (model.reasoningEffort as 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra')
        : undefined;
      const threadOptions = {
        model: model.name,
        ...(codexEffort ? { modelReasoningEffort: codexEffort } : {}),
        workingDirectory: runtime.workingDirectory,
        skipGitRepoCheck: true,
        approvalPolicy: 'never',
        ...(executionExtensionContext || nativeToolPort || getHarnessExecution() ? RESTRICTED_CODEX_THREAD_OPTIONS : {}),
      } as const;
      const ownedThread = nativeOriginalProcessHost ? createOwnedCodexThread({
        host: nativeOriginalProcessHost, env: nativeCodexEnvironment(runtime.env, apiKey),
        config, options: threadOptions, maxTurns: input.maxTurns, executable: privateCodexPath,
        onThreadStarted: threadId => bridge?.bindNativeThread(threadId),
      }) : undefined;
      ordinaryThread = ordinaryThreadPath ? createCodexAppServerThread({
        executable: codexExecutable!, env: nativeCodexEnvironment(runtime.env), config,
        options: threadOptions, resumeThreadId, outputSchema: input.outputSchema, maxTurns: input.maxTurns,
        serviceTier: model.serviceTier ?? 'default',
        // Codex's own compaction keeps whatever its summary says. FLUJO's
        // standing instructions and receipts go back in right after it.
        compactionCarry: () => {
          const carry = nativeCompactionCarry([...messages, ...transcript]);
          if (carry && !carry.complete) ordinarySessionCompatible = false;
          return carry?.text;
        },
        onNotResumable: () => { ordinarySessionCompatible = false; },
        onCompacting: active => input.onSessionEvent?.(contextCompactionStatus(active)),
        ...(forkCandidate ? { fork: { threadId: forkCandidate.session.threadId, lastTurnId: forkCandidate.checkpoint.turnId,
          ...(forkCandidate.session.nativeSessionId ? { sessionId: forkCandidate.session.nativeSessionId } : {}) } } : {}),
        beforeContinuation: input.beforeModelDispatch,
        developerInstructions: [configuration.developerInstructions, systemPrompt].filter(Boolean).join('\n\n'),
        ...(ordinaryQuestion ? {
          onQuestion: (questions: unknown, signal: AbortSignal) =>
            answerCodexUserInput(questions, signal, args => ordinaryQuestion.handler(args, undefined, signal)),
          onAsyncQuestion: async (questions: unknown, signal: AbortSignal) => {
            const result = await answerCodexAsyncUserInput(questions, signal, args => ordinaryQuestion.handler(args, undefined, signal));
            // The declined result did not enter the Codex conversation. Rebuild
            // from canonical history next time instead of sending only a delta.
            if (result.action === 'decline') ordinarySessionCompatible = false;
            return result;
          },
        } : {}),
        // The ordinary path always uses the ChatGPT login, so plan limits sent
        // during the run belong to the same account as the allowance bar. The
        // account key is read once, on the first update, off the event path.
        onRateLimits: rateLimits => {
          allowanceAccount ??= readCodexAllowanceAccountKey().catch(() => undefined);
          void allowanceAccount.then(key => { if (key) recordCodexRateLimitUpdate(key, rateLimits); })
            .catch(() => log.warn('Could not record a Codex allowance update'));
        },
        onUsage: (total, context) => {
          protocolTotal = total;
          usage = forkCandidate ? subtractKnownCodexUsage(total, protocolBaseline)
            : protocolBaseline ? subtractCodexUsage(total, protocolBaseline) : total;
          unknownForkUsage = Boolean(forkCandidate && !usage);
          contextUsage = context;
        },
      }) : undefined;
      const thread = ownedThread ?? ordinaryThread ?? (resumeThreadId
        ? codex!.resumeThread(resumeThreadId, threadOptions)
        : codex!.startThread(threadOptions));

      log.debug('createCompletion via Codex SDK', {
        model: model.name,
        toolCount: effectiveBridgeTools.length,
        hasSystem: Boolean(systemPrompt),
        bridged: Boolean(bridge),
        resumed: Boolean(resumeThreadId),
        workingDirectory: runtime.workingDirectory,
        usingLocalModelCatalog: Boolean(modelCatalogPath),
      });

      const initialInput =
        inputItems.length === 1 && inputItems[0].type === 'text' ? inputItems[0].text : inputItems;
      const continuationInput =
        'Continue the interrupted response from exactly where it stopped. Do not repeat content or tool calls already completed.';

      // Ordinary RPC uses turn/steer. The SDK fallback exposes one input per turn, so
      // steering is implemented as an intentional turn restart on the SAME SDK
      // thread. Completed tool work and transcript messages stay in that thread;
      // the injected text becomes its next user turn. This is materially
      // different from waiting for createCompletion to return, which allowed a
      // long Codex agentic loop to ignore the intervention until it was over.
      let nextTurnInput = initialInput;
      let nextTurnWireMessages: OpenAI.ChatCompletionMessageParam[] | undefined;
      let connectionRetryUsed = false;
      let sdkTurnIndex = 0;
      let nativeLiveObserved = false;
      let nextTurnDelivery: SteeringDelivery | undefined;
      let providerInputStarted = false;
      const source = steeringSource(input);
      while (true) {
        let attemptFailure: Error | undefined;
        let primaryFailure = false;
        let turnSteering: SteeringDelivery | undefined;
        let steeringFailure: unknown;
        let dispatchId: string | undefined;
        const streamedAgentText = new Map<string, string>();
        const turnIndex = sdkTurnIndex++;
        const streamId = (itemId: string) =>
          turnIndex === 0
            ? getStreamMessageId(itemId)
            : getStreamMessageId(`turn_${turnIndex}_${itemId}`);
        const turnAbortController = new AbortController();
        const abortTurn = () => turnAbortController.abort();
        if (abortController.signal.aborted) turnAbortController.abort();
        else abortController.signal.addEventListener('abort', abortTurn, { once: true });
        const watcher = watchSteering({
          source,
          canDeliver: () => !signal?.aborted && !turnSteering && !nextTurnDelivery
            && handoffCalls.length === 0 && unansweredTools.size === 0,
          deliver: async batch => {
            if (ordinaryThread) {
              if (!ordinaryThread.canSteer()) { batch.requeue(); return; }
              for (const message of batch.messages) recordSteeringMessage(message);
              await batch.beforeSend();
              const steerPrompt = await buildCodexSteeringPrompt(batch);
              try {
                if (await ordinaryThread.steer(steerPrompt)) await batch.acknowledge();
                else { ordinarySessionCompatible = false; batch.requeue(); }
              } catch (error) { throw new UncertainSteeringSubmissionError(error); }
              return;
            }
            turnSteering = batch; turnAbortController.abort();
          },
          onError: error => { steeringFailure = error; turnAbortController.abort(); },
        });

        try {
          if (nextTurnDelivery) {
            for (const message of nextTurnDelivery.messages) recordSteeringMessage(message);
            await nextTurnDelivery.beforeSend();
          }
          try {
            dispatchId = await onSdkRequest?.({
              adapter: 'codex-cli',
              operation: ownedThread || ordinaryThread ? 'app-server.turn/start' : 'thread.runStreamed',
              request: {
                input: nextTurnInput,
                options: { signal: '[AbortSignal]', ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}) },
                thread: {
                  resumed: Boolean(resumeThreadId),
                  id: capturedThreadId,
                  options: threadOptions,
                },
              },
              ...(nextTurnWireMessages
                ? { wireMessages: structuredClone(nextTurnWireMessages) }
                : {}),
            });
            if (nativeToolPort && dispatchId !== nativeToolPort.invocationId) {
              throw new Error('Native Codex SDK dispatch receipt differs from its broker origin.');
            }
          } catch (archiveError) {
            if (nativeToolPort || isConversationDurabilityError(archiveError)) throw archiveError;
            rethrowFlowExecutionAuthorityError(archiveError);
            log.warn('Could not archive Codex SDK request', archiveError);
          }
          if (executionExtensionContext) {
            await assertExecutionExtensionCurrent(executionExtensionContext, { conversationId, runId });
          }
          if (abortController.signal.aborted) throw new Error('Codex run cancelled by user.');
          if (sessionTracking && !sessionCleared && !ordinaryThread) {
            sessionCleared = true;
            invalidateCodexSession(sessionTracking.key);
            const forkOnly = sessionBefore && nodeId ? requestCodexSessionFork({ [nodeId]: sessionBefore })?.[nodeId] : undefined;
            onCodexSessionChange?.(forkOnly);
          }
          const { events } = await thread.runStreamed(nextTurnInput, {
            signal: turnAbortController.signal,
            ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
          });

          for await (const event of events) {
            await nativeOriginalProcessHost?.assertOutputCurrent();
            if (signal?.aborted) break;
            if (turnSteering || steeringFailure) break;
            const liveProgress = event.type === 'turn.started'
              || ((event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed')
                && (event.item.type === 'agent_message'
                  || (event.item.type === 'mcp_tool_call' && event.item.status !== 'failed')));
            if (sessionTracking && !sessionCleared && (liveProgress || event.type === 'thread.started')) {
              sessionCleared = true;
              invalidateCodexSession(sessionTracking.key);
              const forkOnly = sessionBefore && nodeId ? requestCodexSessionFork({ [nodeId]: sessionBefore })?.[nodeId] : undefined;
              onCodexSessionChange?.(forkOnly);
            }
            if (nativeToolPort && !nativeLiveObserved && liveProgress) {
              await onNativeSdkLive?.();
              nativeLiveObserved = true;
            }
            if (executionExtensionContext) {
              await assertExecutionExtensionCurrent(executionExtensionContext, { conversationId, runId });
            }
            providerInputStarted = true;
            // runStreamed itself only returns a lazy iterator. Wait for a real
            // accepted turn/event before acknowledging the new user input.
            if (nextTurnDelivery && event.type !== 'thread.started' && event.type !== 'turn.failed'
              && event.type !== 'error') {
              const accepted = nextTurnDelivery;
              nextTurnDelivery = undefined;
              await accepted.acknowledge();
            }
            // A terminal local control (meeting silence) ends this SDK turn at
            // the first safe event boundary, before post-control narration or
            // another tool dispatch can be observed.
            if (shouldEndAgenticTurn?.()) {
              endedByCaller = true;
              turnAbortController.abort();
              break;
            }
            if (event.type === 'thread.started') {
              capturedThreadId = event.thread_id;
              continue;
            }
            // A plain handoff ends at the next event. Spawn handoffs continue
            // until the model produces a message without another spawn call.
            if (handoffCalls.length > 0 && endSpawning) {
              // Native handoff stops this owned turn, not the enclosing run.
              // Its independent exit/pipe-close confirmation below decides
              // completion; real cancellation and tool failures still abort
              // the enclosing controller.
              if (nativeToolPort) turnAbortController.abort();
              else abortController.abort();
              break;
            }
            if (
              event.type === 'item.started' ||
              event.type === 'item.updated' ||
              event.type === 'item.completed'
            ) {
              const item = event.item;
              if (item.type === 'agent_message') {
                const prior = streamedAgentText.get(item.id) ?? '';
                const delta = item.text.startsWith(prior) ? item.text.slice(prior.length) : item.text;
                if (delta) {
                  onModelDelta?.({
                    messageId: streamId(item.id),
                    contentDelta: delta,
                  });
                }
                streamedAgentText.set(item.id, item.text);
              }
            }
            if (event.type === 'item.completed') {
              const item = event.item;
              if (item.type === 'mcp_tool_call' && item.status === 'failed') {
                // Native connection/schema failures can happen before the
                // bridge handler, leaving no FLUJO tool pair. Log a bounded
                // diagnostic without copying any native labels or payloads.
                const knownTool = item.server === 'flujo'
                  ? bridgeTools.find(tool => tool.name === item.tool)?.name
                  : undefined;
                log.error('Codex native MCP tool call failed', {
                  code: 'codex_native_mcp_tool_failed',
                  category: nativeMcpFailureCategory(item.error?.message),
                  ...(runId ? { runId } : {}),
                  ...(nodeId ? { nodeId } : {}),
                  tool: knownTool ?? 'unknown',
                });
              }
              const itemMedia = extractNativeMediaParts(item);
              if (itemMedia.length > 0 && item.type !== 'agent_message') {
                recordMessage(
                  { role: 'assistant', content: '', media: itemMedia },
                  streamId(item.id),
                );
                streamedText = true;
              } else if (item.type === 'agent_message') {
                const messageMedia = extractNativeMediaParts(propertyOf(item, 'content'));
                // A message AFTER spawning means the model stopped queueing
                // workers: end the run without accumulating post-handoff narration.
                if (handoffCalls.length > 0) {
                  if (nativeToolPort) turnAbortController.abort();
                  else abortController.abort();
                  break;
                }
                if (item.text || messageMedia.length > 0) {
                  const phase = (item as { phase?: string }).phase;
                  if (phase === 'final_answer') resultText = item.text;
                  else if (phase !== 'commentary') resultText += (resultText ? '\n\n' : '') + item.text;
                  recordMessage({
                    role: 'assistant',
                    content: item.text,
                    ...(messageMedia.length ? { media: messageMedia } : {}),
                  }, streamId(item.id));
                  streamedText = true;
                }
                streamedAgentText.delete(item.id);
              } else if (item.type === 'command_execution') {
                recordToolPair({
                  id: `call_${uuidv4()}`,
                  name: 'shell',
                  argsJson: JSON.stringify({ command: item.command }),
                  resultContent: item.aggregated_output ?? '',
                  failed: item.status === 'failed',
                });
              } else if (item.type === 'error') {
                log.warn('Codex reported a non-fatal item', { message: item.message });
              }
              // mcp_tool_call items are deliberately NOT recorded here — the bridge
              // handlers already record each call/result pair (with approval and
              // bounding applied), so mirroring the item would duplicate them.
            } else if (event.type === 'turn.completed') {
              await nativeOriginalProcessHost?.observeSdkUsage(event);
              if (!ordinaryThread) usage = event.usage as CodexUsageLike;
              completedTurn = true;
            } else if (event.type === 'turn.failed') {
              const { message, ...facts } = event.error ?? { message: 'unknown error' };
              attemptFailure = Object.assign(new Error(message), facts);
            }

            // Poll after recording the current SDK event. If it carried the end
            // of a tool/message, that durable boundary stays ahead of the user's
            // correction in both the transcript and the resumed Codex thread.
            await watcher.poll();
            if (turnSteering) break;
          }
        } catch (err) {
          primaryFailure = true;
          if (isConversationDurabilityError(err)) throw err;
          rethrowFlowExecutionAuthorityError(err);
          if (completedTurn && !nativeToolPort) {
            log.warn('Codex failed after its finished answer; the next turn starts from the saved chat', { conversationId, nodeId, error: err });
            ordinarySessionCompatible = false;
          } else {
            // The SDK can yield turn.failed and then throw a generic CLI exit
            // error. Preserve the provider's actionable reason (for example a
            // model requiring a newer CLI) instead of replacing it with stderr.
            attemptFailure ??= err instanceof Error ? err : new Error(String(err));
          }
        } finally {
          if (attemptFailure || signal?.aborted) {
            for (const [itemId, text] of streamedAgentText) {
              if (text) recordMessage({ role: 'assistant', content: text }, streamId(itemId));
            }
            streamedAgentText.clear();
          }
          if (ownedThread?.closureConfirmed()) {
            await nativeOriginalProcessHost!.waitForExit();
            if (handoffCalls.length && nativeToolPort && !signal?.aborted) {
              if (!nativeToolPort.confirmHandoffTermination) throw new Error('Native handoff terminal confirmation is unavailable.');
              await nativeToolPort.confirmHandoffTermination(handoffCalls.map(call => call.id!));
              // EOF is expected after this adapter's confirmed handoff termination.
              attemptFailure = undefined;
              completedTurn = true;
            }
          }
          if (dispatchId && nativeToolPort) onNativeSdkFinished?.();
          await watcher.stop();
          abortController.signal.removeEventListener('abort', abortTurn);
          if (dispatchId && onSdkRequestResult) {
            const outcome = nativeToolPort && (attemptFailure || abortController.signal.aborted)
              ? (signal?.aborted || abortController.signal.aborted ? 'cancelled' : 'error')
              : endedByCaller || handoffCalls.length > 0
              ? 'completed'
              : turnSteering || signal?.aborted
                ? 'cancelled'
                : attemptFailure
                  ? 'error'
                  : 'completed';
            try {
              await onSdkRequestResult({ dispatchId, outcome });
            } catch (archiveError) {
              if (isConversationDurabilityError(archiveError) && (primaryFailure || attemptFailure)) {
                // Keep the actual provider/authority failure; teardown below
                // still drains this attempt and no physical retry is added.
              } else {
                if (nativeToolPort || isConversationDurabilityError(archiveError)) throw archiveError;
                rethrowFlowExecutionAuthorityError(archiveError);
                log.warn('Could not update Codex SDK request archive', archiveError);
              }
            }
          }
        }

        if (steeringFailure) throw steeringFailure;
        if (signal?.aborted && handoffCalls.length === 0 && !endedByCaller) {
          turnSteering?.requeue();
          nextTurnDelivery?.requeue();
          throw new Error('Codex run cancelled by user.');
        }
        if (nextTurnDelivery) {
          nextTurnDelivery.requeue();
          nextTurnDelivery = undefined;
          throw attemptFailure ?? new Error('Codex did not accept the steering input.');
        }
        if (turnSteering) {
          for (const [itemId, text] of streamedAgentText) {
            if (text) recordMessage({ role: 'assistant', content: text }, streamId(itemId));
          }
          const steeringMessages = turnSteering.messages;
          const correction = await buildCodexSteeringPrompt(turnSteering);
          if (typeof correction === 'string') {
            nextTurnInput = providerInputStarted ? correction
              : typeof initialInput === 'string' ? `${initialInput}\n\n${correction}`
                : [...initialInput, { type: 'text' as const, text: correction }];
          } else {
            nextTurnInput = providerInputStarted ? correction
              : [...(typeof initialInput === 'string' ? [{ type: 'text' as const, text: initialInput }] : initialInput), ...correction];
          }
          nextTurnDelivery = turnSteering;
          nextTurnWireMessages = structuredClone(steeringMessages);
          // The next answer, not the superseded pre-intervention draft, is the
          // node's effective final output. The earlier prose remains in transcript.
          resultText = '';
          completedTurn = false;
          connectionRetryUsed = false;
          log.info('Restarting Codex SDK turn with mid-run steering message(s)', {
            conversationId,
            count: steeringMessages.length,
          });
          continue;
        }
        if (endedByCaller || !attemptFailure || handoffCalls.length > 0) break;
        if (!getHarnessExecution() && !ordinaryThread && !nativeToolPort && !executionExtensionContext && !connectionRetryUsed && !abortController.signal.aborted && isRetryableCodexConnectionClose(attemptFailure)) {
          connectionRetryUsed = true;
          nextTurnInput = continuationInput;
          nextTurnWireMessages = [{ role: 'user', content: continuationInput }];
          log.warn('Codex connection closed mid-response; continuing the same thread once');
          continue;
        }
        failure = attemptFailure;
        break;
      }

      if (failure && handoffCalls.length === 0 && !endedByCaller) {
        throw Object.assign(new Error(`Codex run failed: ${failure.message}`), {
          status: propertyOf(failure, 'status'), code: propertyOf(failure, 'code'),
        });
      }
    } catch (err) {
      if (isConversationDurabilityError(err)) throw err;
      rethrowFlowExecutionAuthorityError(err);
      if (sessionTracking) {
        invalidateCodexSession(sessionTracking.key);
        onCodexSessionChange?.(undefined);
      }
      // A stale/missing persisted thread must not lose the current user request.
      // Retry exactly once from the full flattened history on a new thread, as
      // long as Codex cannot have received this request yet.
      // Cancellation is terminal and must not start a replacement run.
      if (!getHarnessExecution() && !ordinaryThread?.inputSent() && !nativeToolPort && (resumeThreadId || forkCandidate)
        && !signal?.aborted && handoffCalls.length === 0 && !endedByCaller && transcript.length === 0) {
        log.warn('Codex could not go on with its own conversation; starting a new one from the saved chat', {
          conversationId,
          nodeId,
          model: model.name,
          errorClass: err instanceof Error ? err.name : typeof err,
        });
        return this.createCompletion({ ...input, codexSession: undefined });
      }
      // A handoff aborts the stream on purpose; only genuine errors propagate.
      if (handoffCalls.length === 0 && !endedByCaller) throw err;
    } finally {
      clearAllToolCallCancels();
      signal?.removeEventListener('abort', onExternalAbort);
      const closingThread = ordinaryThread?.close().catch(error => {
        // Another process may still hold this Codex thread, so the next turn starts from the saved chat.
        ordinarySessionCompatible = false;
        log.warn('Codex did not end as expected; its files stay until it has ended', { conversationId, error });
      });
      // Whoever stopped the run does not wait for Codex to end.
      if (!signal?.aborted) await closingThread;
      await bridge?.close().catch(() => undefined);
      try {
        if (!ordinaryThread && runtimeHome && capturedThreadId && !nativeOriginalProcessHost) {
          const snapshot = await readCodexTokenSnapshot(runtimeHome, capturedThreadId);
          if (snapshot && snapshot.timestamp >= invocationStartedAt) {
            contextUsage = snapshot.contextUsage;
            sdkTotalUsage = snapshot.totalUsage;
            // Also captures work before steering/retries and intentional handoffs.
            usage = snapshot.totalUsage;
          }
          if (!sdkFallbackPath && usage && baselineSnapshot) {
            // The terminal SDK event can still supply totals if the final rollout
            // snapshot is unavailable. Never count the known baseline twice.
            usage = subtractCodexUsage(usage, baselineSnapshot.totalUsage);
          }
        }
        if (sdkFallbackPath && resumeThreadId) {
          const baselineTotal = baselineSnapshot?.totalUsage ?? sessionBefore?.totalUsage;
          usage = capturedThreadId === resumeThreadId
            ? subtractKnownCodexUsage(usage, baselineTotal) : undefined;
          unknownResumedSdkUsage = usage === undefined;
        }
      } finally {
        try {
          await privateRuntimeCleanup?.();
        } finally {
          const retireRunFiles = async () => {
            if (scratchDir) await fs.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
            await modelCatalogCleanup?.().catch(() => log.warn('Failed to remove Codex model catalog snapshot'));
            await codexLeaseCleanup?.().catch(() => log.warn('Failed to release Codex CLI lease'));
          };
          if (!ordinaryThread) await retireRunFiles();
          // Codex, or a helper it left running, may still use them: they go once everything ended, and nobody waits for that.
          else void closingThread!.then(() => ordinaryThread!.whenClosed()).then(retireRunFiles)
            .catch(error => log.warn('Could not give back the files of a Codex run', { conversationId, error }));
        }
      }
    }

    if (!nativeToolPort && unansweredTools.size && !handoffCalls.length && !endedByCaller) {
      log.warn('Codex ended its turn while tool calls had no answer; the next turn starts from the saved chat', {
        conversationId, nodeId, toolCalls: unansweredTools.size });
      answerOpenToolCalls(transcript, unansweredTools, onTranscriptMessage);
      ordinarySessionCompatible = false;
    }

    // Routing tool_calls / final answer — same contract as the Claude adapter:
    // handoff calls surface as tool_calls; a plain answer is only re-emitted
    // when nothing streamed (streamed text would otherwise duplicate in the UI).
    if (executionExtensionContext) {
      await assertExecutionExtensionCurrent(executionExtensionContext, { conversationId, runId });
    }
    let finalToolCalls: OpenAI.ChatCompletionMessageFunctionToolCall[] | undefined;
    if (handoffCalls.length > 0) {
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
      recordMessage({ role: 'assistant', content: resultText || '' });
    }

    if (sessionTracking) {
      const reusable =
        completedTurn && ordinarySessionCompatible &&
        !failure &&
        !signal?.aborted &&
        !endedByCaller &&
        handoffCalls.length === 0 &&
        capturedThreadId;
      if (reusable) {
        const ephemeralTailCount = Math.min(messages.length, Math.max(0, Math.floor(input.ephemeralTailCount ?? 0)));
        const durableMessages = ephemeralTailCount > 0 ? messages.slice(0, -ephemeralTailCount) : messages;
        const historyBase = input.sessionHistoryMessages ?? durableMessages;
        const transcriptHistory = input.sessionHistoryMessages ? toApiMessages(transcript) : transcript;
        const historyHash = computeCodexHistoryHash([...historyBase, ...transcriptHistory]);
        const seenMessageCount = historyBase.length + transcriptHistory.length;
        const completedNativeTurn = ordinaryThread?.completedTurnId?.();
        const earlier = completedCodexCheckpoints(sessionBefore).filter(checkpoint => !forkCandidate
          || checkpoint.seenMessageCount <= forkCandidate.checkpoint.seenMessageCount);
        const checkpoints = completedNativeTurn && protocolTotal
          ? [...earlier, { turnId: completedNativeTurn, historyHash, seenMessageCount, totalUsage: protocolTotal }].slice(-32)
          : undefined;
        const totalUsage = protocolTotal ?? sdkTotalUsage;
        const stored = recordCodexSession(sessionTracking.key, {
          adapter: sessionTracking.configuration.adapter,
          provider: sessionTracking.configuration.provider,
          threadId: capturedThreadId!,
          ...(totalUsage ? { totalUsage } : {}),
          ...(checkpoints ? { checkpoints } : {}),
          ...(ordinaryThread?.nativeSessionId?.() ? { nativeSessionId: ordinaryThread.nativeSessionId() } : {}),
          ...(forkCandidate ? { forkedFrom: { threadId: forkCandidate.session.threadId, turnId: forkCandidate.checkpoint.turnId } }
            : sessionBefore?.forkedFrom ? { forkedFrom: sessionBefore.forkedFrom } : {}),
          configurationHash: sessionTracking.prefixHash,
          prefixHash: sessionTracking.prefixHash,
          seenMessageCount,
          historyHash,
        });
        onCodexSessionChange?.(stored);
      } else {
        invalidateCodexSession(sessionTracking.key);
        onCodexSessionChange?.(undefined);
      }
      log.debug('Codex SDK thread usage', {
        conversationId,
        nodeId,
        sessionResume: Boolean(sessionResume),
        resumedThisTurn: Boolean(resumeThreadId),
        capturedThread: Boolean(capturedThreadId),
        completedTurn,
        inputMessages: messages.length,
        transcriptMessages: transcript.length,
        watermark: messages.length + transcript.length,
        endedByHandoff: handoffCalls.length > 0,
        endedByCaller,
      });
    }

    const mappedUsage = mapCodexUsage(usage);

    const completion: OpenAI.Chat.Completions.ChatCompletion = {
      id: `codex_${uuidv4()}`,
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
            content: resultText || null,
            refusal: null,
            ...(finalToolCalls ? { tool_calls: finalToolCalls } : {}),
          },
        },
      ],
      ...(!unknownResumedSdkUsage && !unknownForkUsage && !ordinaryThread?.usageUnknown() ? { usage: {
        prompt_tokens: mappedUsage.promptTokens,
        completion_tokens: mappedUsage.completionTokens,
        total_tokens: mappedUsage.totalTokens,
        ...(mappedUsage.reasoningTokens != null ? { completion_tokens_details: { reasoning_tokens: mappedUsage.reasoningTokens } } : {}),
        // Same fresh/cached split surfaced for the Claude path (#87): the cheap
        // cache RE-READ and cache-write subsets ride in OpenAI's usage details.
        ...(
          mappedUsage.cacheReadTokens != null || mappedUsage.cacheWriteTokens != null
            ? {
                prompt_tokens_details: {
                  cached_tokens: mappedUsage.cacheReadTokens ?? 0,
                  cache_write_tokens: mappedUsage.cacheWriteTokens ?? 0,
                },
              }
            : {}
        ),
      } } : {}),
    };

    return { completion, transcript, contextUsage,
      ...(nativeToolPort ? { nativeSdkTerminal: completedTurn && !abortController.signal.aborted
        && !signal?.aborted && !failure } : {}) };
  }
}
