import { isHandoffToolName } from '@/shared/utils/handoffNaming';
import { refusalText } from '@/shared/utils/refusalText';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import type { Usage } from '@agentclientprotocol/sdk/unstable';
import { v4 as uuidv4 } from 'uuid';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createLogger } from '@/utils/logger';
import { rethrowFlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { registerToolCall, releaseToolCall } from '@/backend/execution/flow/toolCancelRegistry';
import { assertOwnerCredentialAdapterRoute, ExecutionExtensionError } from '@/backend/execution/extensions';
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
import { CompletionAdapter, CompletionInput, CompletionResult, observeSdkRequest, type SteeringDelivery } from './types';
import { prepareSteeringWireMessages, steeringSource, UncertainSteeringSubmissionError, watchSteering } from './liveSteering';
import { normalizeMessageInput } from './messageNormalization';
import type { BridgeTool } from './codexToolBridge';
import { callerToolNames, callerToolResultText } from './callerTools';
import { paceToolCallArguments } from './toolArgumentPacing';
import { extractMediaParts, extractNativeMediaParts } from './messageUtils';
import { classifyStatisticsError, createStatisticsEvent, recordStatisticsEvent } from '@/backend/services/statistics';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import { roundLimit } from '@/shared/types/model/model';
import { ANTIGRAVITY_STARTUP_TIMEOUT_MS, antigravityProfileFor } from './antigravityAcpProfile';
import { antigravityAbortError, antigravityProblem, isAntigravityProblem } from './antigravityAcpErrors';
import { antigravityContinueNote, AntigravityRestarts } from './antigravityRestart';
import { AntigravityRounds } from './antigravityRounds';
import { leaseAntigravitySession, type AntigravityLease } from './antigravityAcpPool';
import { picturesForAntigravity, toolResultForAntigravity, type AntigravityPicture } from './antigravityPictures';
import {
  AntigravityAcpTurn, antigravityToolGuide, frameAntigravityPrompt, mapAntigravityUsage, reportedAntigravityCounters, type AntigravityTurnOutcome,
} from './antigravityAcpTurn';
import {
  antigravityHistoryHash, antigravitySessionPrefix, countLeadingSystemMessages, findAntigravityResume, openAntigravitySession,
  type AntigravityResume, type AntigravitySession,
} from './antigravityAcpSession';
import {
  AntigravityInputLimitError, refitAntigravityMessagesForInputLimit,
} from './antigravityInputCompaction';
import { compactForWire } from '@/backend/execution/flow/handlers/compactForWire';
import {
  captureOversizedToolResultsForRefit,
  OVERFLOW_TOOL_RESULT_HEAD_CHARS,
} from '@/backend/execution/flow/handlers/contextWindowFit';
import { persistModelMedia } from '@/backend/execution/flow/handlers/modelMedia';
import { adaptMediaInputsForModel, modelSeesImages } from '@/backend/services/chatAttachments/modelInput';
import { filterUnsupportedMediaInputs, hydrateRunResourceMedia } from '@/backend/services/model/mediaHandoff';
import { antigravityModelTakesEffort, isAntigravityEffort } from '@/shared/types/model/antigravityEffort';
import { ANTIGRAVITY_RUN_WAIT_STATUS } from '@/shared/types/model/antigravitySignIn';
import { ANTIGRAVITY_RESTART_STATUS } from '@/shared/types/model/antigravityProblems';
import { assertAntigravitySignInUse, antigravitySignInWorked, outsideAppSignInError, withAntigravitySignInRun } from './antigravitySignIn';
import { modelCallerOf } from './modelCaller';
import { createRecordedAt } from './recordedAt';
import { OWN_TEXTS } from '@/shared/ownTexts';

const log = createLogger('backend/services/model/adapters/antigravityCliAdapter');
/** agy offers each tool to the model as `mcp_flujo_<name>`, and Gemini function names end at 64 characters. */
const MAX_TOOL_NAME_LEN = 54;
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

function antigravityBridgeResult(result: CallToolResult): CallToolResult {
  // Preserve JSON primitive/array/null results for MCP clients that promote
  // text to structuredContent, which must be a record. Content stays unchanged.
  if (result.structuredContent || result.content[0]?.type !== 'text') return result;
  try {
    const parsed: unknown = JSON.parse(result.content[0].text);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return result;
    return { ...result, structuredContent: { result: parsed } };
  } catch {
    return result;
  }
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

/** Official Antigravity CLI owns the model loop over ACP; FLUJO owns every exposed tool. */
export class AntigravityCliAdapter implements CompletionAdapter {
  async createCompletion(input: CompletionInput): Promise<CompletionResult> {
    assertOwnerCredentialAdapterRoute(input.model, 'antigravity-cli');
    // Ordinary MCP-only isolation is not an attested banking restriction profile.
    // Reject direct callers before reading messages, credentials or configuration.
    if (input.executionExtensionContext) {
      throw new ExecutionExtensionError('execution_model_adapter_forbidden');
    }
    if (input.apiKey) return this.runTurn(input);
    // Without an API key the turn runs on the computer's Google sign-in.
    if (modelCallerOf(input) === 'outside-app') throw outsideAppSignInError();
    await assertAntigravitySignInUse();
    const result = await withAntigravitySignInRun({
      signal: input.signal,
      onWaiting: () => input.onSessionEvent?.({ kind: ANTIGRAVITY_RUN_WAIT_STATUS, state: 'waiting' }),
      onStarted: () => input.onSessionEvent?.({ kind: ANTIGRAVITY_RUN_WAIT_STATUS, state: 'started' }),
    }, () => this.runTurn(input));
    antigravitySignInWorked();
    return result;
  }

  private async runTurn(input: CompletionInput): Promise<CompletionResult> {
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
      authorizePersonaCoreMcp,
      afterToolDispatch,
      commitDurableMutation,
      conversationId,
      runId,
      nodeId,
      runResourceMarkers,
      toolResults,
      sessionResume,
      clientToolRelay,
    } = input;
    const fullInput = normalizeMessageInput(messages, runResourceMarkers);
    const others = messages.flatMap(message => message.role === 'user' ? extractMediaParts(message.content) : []).filter(({ type }) => type !== 'image');
    if (others.length || messages.some(message => extractNativeMediaParts(message.content).length > 0)) {
      throw new Error('Antigravity CLI connections take text and pictures. Use a native Gemini connection for document, audio, or video attachments.');
    }
    if (apiKey.includes('${global:')) throw antigravityProblem('api_key_missing');
    const callerNames = callerToolNames({ tools, toolNameMap, localToolExecutors, clientToolRelay });
    const profile = await antigravityProfileFor(apiKey);

    const abortController = new AbortController();
    const maxTurns = roundLimit(input.maxTurns);
    const closingTools = new AbortController();
    const toolSignal = AbortSignal.any([abortController.signal, closingTools.signal]);
    const awaitTool = <T>(task: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => {
      if (toolSignal.aborted) { reject(antigravityAbortError()); return; }
      const aborted = () => { reject(antigravityAbortError()); };
      toolSignal.addEventListener('abort', aborted, { once: true });
      Promise.resolve().then(() => {
        if (toolSignal.aborted) throw antigravityAbortError();
        return task();
      }).then(resolve, reject).finally(() => toolSignal.removeEventListener('abort', aborted));
    });
    let bridgeDispatches = 0;
    let endedByCaller = false;
    let activeTurn: AntigravityAcpTurn | undefined;
    let fatalError: unknown;
    const stopTurn = (failure?: unknown): void => {
      if (failure instanceof Error) activeTurn?.fail(failure);
      else activeTurn?.cancel();
    };
    const endedToolResult = (): CallToolResult => ({
      content: [{ type: 'text', text: 'This agentic turn has ended; no further tools may run.' }],
      isError: true,
    });
    const onExternalAbort = () => { abortController.abort(); stopTurn(); };
    if (signal?.aborted) {
      abortController.abort();
    } else {
      signal?.addEventListener('abort', onExternalAbort, { once: true });
    }

    // Transcript recording — identical contract to the Claude adapter: stable
    // ids, streamed live as produced, returned for persistence.
    const transcript: FlujoChatMessage[] = [];
    const unansweredTools = new Set<string>();
    const pendingToolCalls = new Map<string, { call: Pick<ToolInteraction, 'id' | 'name' | 'argsJson'>; messageId: string }>();
    const nextMessageTime = createRecordedAt();
    // Every invocation has unique ids; streamed drafts and durable transcript
    // entries reuse the same id so React reconciles them without duplication.
    const streamMessageNamespace = `${Date.now()}_${uuidv4()}`;
    const getStreamMessageId = (itemId: string): string =>
      `stream_antigravity_cli_${streamMessageNamespace}_${itemId}`;
    const recordMessage = (msg: TranscriptMessage, id = `m_${uuidv4()}`): void => {
      const full = { ...msg, id, timestamp: nextMessageTime() } as FlujoChatMessage;
      transcript.push(full);
      onTranscriptMessage?.(full);
    };
    const recordSteeringMessage = (message: FlujoChatMessage): void => {
      // Preserve the id chosen by the inject route so the durable/live copy
      // reconciles the optimistic user bubble. A restart can deliver it again.
      if (transcript.some(({ id }) => id === message.id)) return;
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
      pendingToolCalls.delete(ti.id);
      unansweredTools.add(ti.id);
      recordMessage({
        role: 'assistant',
        content: '',
        tool_calls: [{ id: ti.id, type: 'function', function: { name: ti.name, arguments: ti.argsJson } }],
      }, messageId);
    };
    // The MCP bridge receives complete arguments. Project paced name-first
    // deltas under the SAME message
    // id the durable transcript message will use. The streamed draft therefore
    // fills in visibly and is then reconciled (not duplicated) by the durable
    // message. Presentation only — approval and execution keep using `argsJson`.
    const streamToolCall = async (
      ti: Pick<ToolInteraction, 'id' | 'name' | 'argsJson'>,
    ): Promise<void> => {
      ensureToolCallCancel(ti.id);
      // Reserve the tool boundary before paced argument projection yields.
      unansweredTools.add(ti.id);
      const messageId = getStreamMessageId(`toolcall_${ti.id}`);
      pendingToolCalls.set(ti.id, { call: ti, messageId });
      await awaitTool(() => paceToolCallArguments({
        messageId,
        callId: ti.id,
        name: ti.name,
        argsJson: ti.argsJson,
        onModelDelta: onModelDelta ? delta => { if (!toolSignal.aborted) onModelDelta(delta); } : undefined,
      }));
      if (toolSignal.aborted) throw antigravityAbortError();
      recordToolCall(ti, messageId);
    };
    const seesPictures = modelSeesImages(model);
    const keepToolMedia = async (items: CallToolResult['content']): Promise<import('@/shared/types/model/media').ModelMediaPart[]> => {
      const extracted = items.length ? extractNativeMediaParts(items) : [];
      if (!extracted.length || !conversationId) return extracted;
      const persist = () => persistModelMedia(extracted, conversationId, nodeId);
      return commitDurableMutation ? commitDurableMutation(persist) : persist();
    };
    const recordToolResult = (ti: Pick<ToolInteraction, 'id' | 'resultContent' | 'ui'> & {
      failed: boolean;
      media?: import('@/shared/types/model/media').ModelMediaPart[];
    }): void => {
      clearToolCallCancel(ti.id);
      if (!unansweredTools.has(ti.id)) return;
      recordMessage({
        role: 'tool',
        tool_call_id: ti.id,
        content: ti.resultContent,
        ...(ti.failed ? { toolFailed: true } : {}),
        ...(ti.media?.length ? { media: ti.media } : {}),
        ...(ti.ui ? { ui: ti.ui } : {}),
      });
      unansweredTools.delete(ti.id);
    };
    // Spawn-with-brief bookkeeping (issue #156), mirroring the Claude adapter.
    const handoffCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let endSpawning = false;
    let finalizingPlainHandoff = false;
    let rejectedPostHandoffTool = false;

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
      programSignal?: AbortSignal,
    ): Promise<CallToolResult | null> => {
      if (!requestToolApproval) return null;
      const { approved, said } = await awaitTool(() => requestToolApproval({ id: callId, name, offeredAs, args, programSignal }));
      if (approved && !abortController.signal.aborted && !shouldEndAgenticTurn?.()) return null;
      const rejectionText = refusalText(said);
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
    const usedNames = new Set((tools ?? []).filter(tool => isHandoffToolName(tool.function.name) || localToolExecutors?.[tool.function.name]
      || callerNames.has(tool.function.name)).map(tool => tool.function.name));
    const unguardedBridgeTools: BridgeTool[] = (tools ?? [])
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
              if (abortController.signal.aborted || shouldEndAgenticTurn?.()) return endedToolResult();
              const callId = `call_${uuidv4()}`;
              const argsJson = JSON.stringify(args ?? {});
              await streamToolCall({ id: callId, name: fnName, argsJson });
              const callSignal = requestSignal ? AbortSignal.any([requestSignal, toolSignal]) : toolSignal;
              const result = await clientToolRelay!.call({ name: fnName, arguments: argsJson, providerCallId: callId }, callSignal);
              if (callSignal.aborted) throw antigravityAbortError();
              const split = splitToolResultMedia(result);
              const media = await keepToolMedia(split.mediaItems);
              recordToolResult({ id: callId, resultContent: callerToolResultText(split.textResult), failed: result.isError === true, media });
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
              if (abortController.signal.aborted || shouldEndAgenticTurn?.()) return endedToolResult();
              const decision = requestToolApproval && await awaitTool(() => requestToolApproval({ id: `call_${uuidv4()}`, name: fnName, offeredAs: fnName, args: args ?? {} }));
              if (decision && !decision.approved) {
                return { content: [{ type: 'text', text: refusalText(decision.said) }], isError: true };
              }
              await checkToolFence();
              const toolStartedAt = Date.now();
              if (handoffCalls.length >= 32) return { content: [{ type: 'text', text: 'Maximum parallel handoffs reached.' }], isError: true };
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
              log.debug('Antigravity CLI requested handoff', { tool: fnName, callIndex: handoffCalls.length, spawnable });
              if (!spawnable) {
                // Close dispatch/steering, then drain the native final answer
                // and usage within this invocation's existing budgets.
                finalizingPlainHandoff = true;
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
              if (abortController.signal.aborted || shouldEndAgenticTurn?.()) return endedToolResult();
              const callId = `call_${uuidv4()}`;
              const argsJson = JSON.stringify(args ?? {});
              // The bridge receives a call only after Antigravity CLI has assembled its
              // arguments. Surface it immediately, before approval or execution,
              // so the existing UI renders a live pending tool card whose
              // arguments stream in (#337) instead of appearing all at once.
              await streamToolCall({ id: callId, name: fnName, argsJson });
              const denied = await gate(callId, fnName, fnName, args ?? {}, undefined, requestSignal);
              if (denied) return denied;
              await checkToolFence(callId);
              log.debug('Antigravity CLI local tool call', { tool: fnName });
              const toolStartedAt = Date.now();
              let resultContent: string;
              let localMedia: CallToolResult['content'] = [];
              let isError = false;
              let failed = false;
              const perCallController = ensureToolCallCancel(callId);
              const baseLocalSignal = requestSignal ? AbortSignal.any([toolSignal, requestSignal]) : toolSignal;
              const localCallSignal = perCallController
                ? AbortSignal.any([baseLocalSignal, perCallController.signal])
                : baseLocalSignal;
              try {
                const localResult = await awaitTool(() => localExec(args ?? {}, { signal: localCallSignal, toolCallId: callId }));
                const split = splitToolResultMedia(localResult as CallToolResult);
                localMedia = split.mediaItems;
                failed = split.textResult?.isError === true;
                resultContent = savedToolResult(split.textResult);
                if (toolSignal.aborted) throw antigravityAbortError();
                if (afterToolDispatch) await awaitTool(afterToolDispatch);
              } catch (err) {
                if ((err as { code?: unknown })?.code === 'flow_execution_authority_lost' || (toolSignal.aborted && (err as Error)?.name === 'AbortError')) throw err;
                resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
                isError = true;
                failed = true;
              } finally {
                clearToolCallCancel(callId);
              }
              const media = await keepToolMedia(localMedia);
              recordToolResult({ id: callId, resultContent, failed, media });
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
            if (abortController.signal.aborted || shouldEndAgenticTurn?.()) return endedToolResult();
            const callId = `call_${uuidv4()}`;
            const argsJson = JSON.stringify(args ?? {});
            // Emit before the approval gate and mcpService call. Large/slow tools
            // therefore appear in chat as pending as soon as the MCP request
            // reaches FLUJO instead of after their result is available, with the
            // arguments paced into the card while they are still being read (#337).
            await streamToolCall({ id: callId, name: readableName, argsJson });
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
              requestSignal,
            );
            if (denied) return denied;
            await checkToolFence(callId);
            if (authorizePersonaCoreMcp) await awaitTool(() => authorizePersonaCoreMcp(server, callerNodeId));
            log.debug('Antigravity CLI tool call', { server, tool: originalTool, exposedAs: readableName });
            const toolStartedAt = Date.now();
            const perCallController = ensureToolCallCancel(callId);
            const baseMcpSignal = requestSignal ? AbortSignal.any([toolSignal, requestSignal]) : toolSignal;
            const mcpCallSignal = perCallController
              ? AbortSignal.any([baseMcpSignal, perCallController.signal])
              : baseMcpSignal;
            let result: Awaited<ReturnType<typeof mcpService.callTool>>;
            try {
              result = await awaitTool(() => withToolCallOfRun({ toolCallId: callId, conversationId, runId, ...(nodeId ? { node: { nodeId } } : {}) }, () => mcpService.callTool(
                server,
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
                // Antigravity CLI-driven Bash session landed under `caller:<nodeId>` and was
                // never released when the run ended.
                ownerScopeForRun({ runId, conversationId }),
                conversationId ? { conversationId } : undefined,
              )));
            } finally {
              clearToolCallCancel(callId);
            }
            if (toolSignal.aborted) throw antigravityAbortError();
            if (afterToolDispatch) await awaitTool(afterToolDispatch);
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
              const resultStore = toolResults?.store ?? conversationId;
              const captured = await captureAdapterToolResult({
                rawResult: rawCallResult,
                resultStore,
                server,
                toolName: originalTool,
                toolCallId: callId,
                nodeId: callerNodeId,
                commitDurableMutation,
                onCaptured: conversationId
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
                    rethrowFlowExecutionAuthorityError(err);
                    log.warn('boundToolResult failed on Antigravity CLI path; keeping full result', err);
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


    const checkToolFence = async (toolCallId?: string): Promise<void> => {
      if (toolSignal.aborted) throw antigravityAbortError();
      if (shouldEndAgenticTurn?.()) throw new Error('This agentic turn has ended.');
      if (beforeToolDispatch) await awaitTool(() => beforeToolDispatch(toolCallId));
      if (toolSignal.aborted) throw antigravityAbortError();
      if (shouldEndAgenticTurn?.()) throw new Error('This agentic turn has ended.');
    };
    let activeToolCount = 0;
    let answersMissing = false;
    let onToolsIdle: (() => void) | undefined;
    const waitForTools = async (): Promise<void> => {
      if (activeToolCount && !toolSignal.aborted) {
        try { await awaitTool(() => new Promise<void>(resolve => { onToolsIdle = resolve; })); }
        catch (error) { if ((error as Error)?.name !== 'AbortError') throw error; }
      }
    };
    const bridgeTools: BridgeTool[] = unguardedBridgeTools.map(tool => ({
      ...tool,
      handler: async (args, requestIdentity, requestSignal) => {
        flushText();
        if (endSpawning || toolSignal.aborted || shouldEndAgenticTurn?.()) {
          if (finalizingPlainHandoff) rejectedPostHandoffTool = true;
          return endedToolResult();
        }
        if (handoffCalls.length && !isHandoffToolName(tool.name)) {
          endSpawning = true;
          stopTurn();
          return endedToolResult();
        }
        activeToolCount++;
        try {
          bridgeDispatches++;
          return antigravityBridgeResult(toolResultForAntigravity(
            await tool.handler(args, requestIdentity, requestSignal),
            { takesPictures: activeTurn?.takesPictures ?? true, seesPictures },
          ));
        } catch (error) {
          // The HTTP bridge converts thrown failures to MCP errors. Keep a lost
          // execution fence fatal to the model run, rather than letting it retry.
          try { rethrowFlowExecutionAuthorityError(error); } catch (authorityError) {
            fatalError = authorityError;
            abortController.abort();
            stopTurn(authorityError);
          }
          settlePendingTools(error instanceof Error && error.name === 'AbortError' ? 'tool cancelled' : 'tool failed');
          throw error;
        } finally {
          activeToolCount--;
          if (!activeToolCount) { onToolsIdle?.(); onToolsIdle = undefined; }
          const callerEnded = shouldEndAgenticTurn?.() ?? false;
          if ((endSpawning && !finalizingPlainHandoff) || callerEnded) {
            endedByCaller = callerEnded || handoffCalls.length === 0;
            stopTurn();
          }
        }
      },
    }));
    const toolDefinitions = bridgeTools.map(({ name, description, inputSchema, annotations }) => ({
      name, description, inputSchema, ...(annotations ? { annotations } : {}),
    }));

    let pendingText = '';
    let pendingMessageId = getStreamMessageId(`text_${uuidv4()}`);
    let resultText = '';
    let liveMessageId: string | undefined;
    let producedAssistantOutput = false;
    const flushText = (): void => {
      if (!pendingText) return;
      resultText = pendingText;
      liveMessageId = pendingMessageId;
      recordMessage({ role: 'assistant', content: pendingText }, pendingMessageId);
      pendingText = '';
      pendingMessageId = getStreamMessageId(`text_${uuidv4()}`);
    };
    const settlePendingTools = (reason: string): void => {
      for (const id of unansweredTools) {
        const pending = pendingToolCalls.get(id);
        if (pending) recordToolCall(pending.call, pending.messageId);
        recordToolResult({ id, resultContent: reason, failed: true });
      }
    };
    const onText = (delta: string): void => {
      if (fatalError) return;
      if (shouldEndAgenticTurn?.()) { endedByCaller = true; stopTurn(); return; }
      // Parallel spawn routing stops at narration as before. A plain handoff
      // has already closed every bridge handler; keep its terminal answer.
      if (handoffCalls.length && !finalizingPlainHandoff) { endSpawning = true; stopTurn(); return; }
      producedAssistantOutput ||= Boolean(delta.trim());
      pendingText += delta;
      onModelDelta?.({ messageId: pendingMessageId, contentDelta: delta });
    };
    const onToolBoundary = (): void => {
      if (shouldEndAgenticTurn?.()) { endedByCaller = true; stopTurn(); return; }
      flushText();
    };

    // Steering: a second prompt while the first runs; agy folds it into the running turn.
    const source = steeringSource(input);
    let steering: SteeringDelivery | undefined;
    let steersLeft = maxTurns ?? Number.POSITIVE_INFINITY;
    const watcher = watchSteering({
      source,
      canDeliver: () => Boolean(activeTurn?.open) && !activeToolCount && !steering && steersLeft > 0
        && !abortController.signal.aborted && !endSpawning && !handoffCalls.length,
      deliver: async batch => {
        await batch.beforeSend();
        const steeredWire = await prepareSteeringWireMessages(batch, { model, conversationId, nodeId, commitDurableMutation });
        const turn = activeTurn;
        if (!turn?.open || activeToolCount || steering || abortController.signal.aborted || endSpawning || handoffCalls.length) {
          batch.requeue();
          return;
        }
        steersLeft--;
        steering = batch;
        flushText();
        for (const message of batch.messages) recordSteeringMessage(message);
        const steer = normalizeMessageInput(steeredWire, runResourceMarkers);
        const { pictures, notes } = picturesForAntigravity(steer.images, turn.takesPictures);
        turn.steer(frameAntigravityPrompt([steer.text, ...notes].join('\n')), result => {
          steering = undefined;
          if (result === 'accepted') { void batch.acknowledge(); return; }
          if (result === 'rejected') { batch.requeue(); return; }
          fatalError = new UncertainSteeringSubmissionError(new Error('Antigravity steering may have reached the CLI.'));
          stopTurn(fatalError as Error);
        }, pictures);
      },
      onError: error => { fatalError = error; stopTurn(error); },
    });

    let lease: AntigravityLease | undefined;
    let keepLease = false;
    /** The saved checkpoint still names the leased conversation: it was not cleared for this turn's prompt. */
    let checkpointKept = true;
    let outcome: AntigravityTurnOutcome | undefined;
    const restarts = new AntigravityRestarts();
    const rounds = new AntigravityRounds(maxTurns ?? Number.POSITIVE_INFINITY);
    const refusedByGoogle = (error: unknown): boolean => isAntigravityProblem(error) && error.code === 'request_rejected';
    let refused = false;
    /** Usage of the sessions that failed before the run went on; a failed session may not have told any. */
    const earlierUsage: Usage[] = [];
    let earlierUsageComplete = true;
    const runMessages: OpenAI.ChatCompletionMessageParam[] = [...messages];
    const ephemeralTailCount = Math.min(runMessages.length, Math.max(0, Math.floor(input.ephemeralTailCount ?? 0)));
    const durableMessages = ephemeralTailCount > 0 ? runMessages.slice(0, -ephemeralTailCount) : runMessages;
    const ephemeralTail = ephemeralTailCount > 0 ? runMessages.slice(-ephemeralTailCount) : [];
    const historyMessages = (input.sessionHistoryMessages ?? durableMessages) as OpenAI.ChatCompletionMessageParam[];
    // Session continuity keeps one ACP session per conversation node. Any
    // change to what that session was built from sends the whole conversation.
    const leadingSystemMessageCount = countLeadingSystemMessages(historyMessages);
    const effort = antigravityModelTakesEffort(model.name) && isAntigravityEffort(model.reasoningEffort) ? model.reasoningEffort : undefined;
    const sessionPrefix = sessionResume && conversationId && nodeId ? antigravitySessionPrefix({
      systemPrompt: fullInput.systemPrompt ?? '', model: model.name, effort: effort ?? null, maxTurns,
      tools: toolDefinitions,
      bindings: toolNameMap ?? {}, localExecutors: Object.keys(localToolExecutors ?? {}).sort(),
      credential: profile.id,
    }) : undefined;
    let session: AntigravitySession | undefined;
    let resume: AntigravityResume | undefined;
    const openCheckpoint = async (prefixHash: string): Promise<{ session: AntigravitySession; resume?: AntigravityResume } | undefined> => {
      let opened: AntigravitySession | undefined;
      try {
        opened = await openAntigravitySession(conversationId!, nodeId!);
        if (!opened) return undefined;
        let found = historyMessages.length === durableMessages.length
          ? findAntigravityResume(opened.record, { prefixHash, profileId: profile.id, messages: historyMessages, leadingSystemMessageCount })
          : undefined;
        if (found) found = { ...found, delta: durableMessages.slice(opened.record!.seenMessageCount) };
        const news = found && normalizeMessageInput([...found.delta, ...ephemeralTail], runResourceMarkers);
        if (news && !news.text.trim() && !news.images.length) found = undefined;
        return { session: opened, ...(found ? { resume: found } : {}) };
      } catch {
        await opened?.release().catch(() => {});
        log.warn('Antigravity session is unavailable; sending the full conversation');
        return undefined;
      }
    };
    const promptFor = async ({ continued, takesPictures }: AntigravityLease, continueNote: string | undefined): Promise<{
      prompt: string; pictures: AntigravityPicture[]; wireMessages: OpenAI.ChatCompletionMessageParam[];
    }> => {
      let wireMessages: OpenAI.ChatCompletionMessageParam[] = continueNote
        ? [
            ...runMessages,
            ...await hydrateRunResourceMedia(
              await adaptMediaInputsForModel(toApiMessages(transcript), model),
              nodeId,
              { conversationId, commitDurableMutation },
            ),
            { role: 'user', content: continueNote },
          ]
        : resume && continued ? [...resume.delta, ...ephemeralTail] : runMessages;
      if (!seesPictures) wireMessages = filterUnsupportedMediaInputs(wireMessages, ['text']);
      let effectiveMarkers = runResourceMarkers;
      // Safety net when a fresh session (or a failed resume fallback whose
      // providerWire preflight was skipped) would exceed agy's safe prompt budget.
      if (!continued) {
        const toolGuideChars = antigravityToolGuide(toolDefinitions).length;
        let refit = refitAntigravityMessagesForInputLimit(wireMessages, {
          resourceMarkers: effectiveMarkers,
          toolGuideChars,
        });
        if (refit.capacityExceeded && conversationId) {
          effectiveMarkers = await captureOversizedToolResultsForRefit(
            conversationId,
            wireMessages,
            effectiveMarkers,
            nodeId,
          );
          const captured = compactForWire(wireMessages, {
            resourceMarkers: effectiveMarkers,
            canUseTools: true,
            compactRecentToolResults: true,
            allowLossyTruncation: false,
            toolResultHeadChars: OVERFLOW_TOOL_RESULT_HEAD_CHARS,
          });
          refit = refitAntigravityMessagesForInputLimit(captured, {
            resourceMarkers: effectiveMarkers,
            toolGuideChars,
          });
        }
        if (refit.capacityExceeded) throw new AntigravityInputLimitError(refit.finalCharacters);
        if (refit.compacted) {
          wireMessages = refit.messages;
          log.warn('Refitted Antigravity CLI full-history prompt inside adapter fallback', {
            conversationId,
            nodeId,
            beforeCharacters: refit.originalCharacters,
            afterCharacters: refit.finalCharacters,
            omitted: refit.omitted,
          });
        }
      }
      const normalized = normalizeMessageInput(wireMessages, effectiveMarkers);
      const { pictures, notes } = picturesForAntigravity(normalized.images, takesPictures);
      // A continued session already holds the tool list from its first prompt.
      const prompt = frameAntigravityPrompt([
        normalized.systemPrompt ? `<system_instructions>\n${normalized.systemPrompt}\n</system_instructions>` : '',
        continued ? '' : antigravityToolGuide(toolDefinitions), normalized.text, ...notes,
      ].filter(Boolean).join('\n\n'));
      return { prompt, pictures, wireMessages };
    };
    const restartAllowed = (): boolean => !fatalError && !abortController.signal.aborted && !endSpawning
      && !handoffCalls.length && !endedByCaller && !shouldEndAgenticTurn?.();
    /** The failed session is closed; a tool that still runs finishes first, so the new session learns its result. */
    const leaveFailedSession = async (error: unknown): Promise<void> => {
      log.warn('Antigravity failed in the middle of a run; FLUJO goes on in a new session', {
        conversationId, nodeId, code: isAntigravityProblem(error) ? error.code : undefined, reason: error instanceof Error ? error.message : undefined, toolCalls: bridgeDispatches,
      });
      const failed = activeTurn;
      activeTurn = undefined;
      outcome = undefined;
      input.onSessionEvent?.({ kind: ANTIGRAVITY_RESTART_STATUS, state: 'restarting' });
      await waitForTools();
      flushText();
      settlePendingTools('tool cancelled');
      earlierUsage.push(...failed?.usage ?? []);
      if (failed?.prompted && !failed.usage.length) earlierUsageComplete = false;
      const failedLease = lease;
      lease = undefined;
      await failedLease?.release(false, { refused: refusedByGoogle(error) });
    };
    const pauseBeforeRestart = async (ms: number): Promise<void> => {
      await delay(ms, undefined, { signal: abortController.signal }).catch(() => { throw antigravityAbortError(); });
      input.onSessionEvent?.({ kind: ANTIGRAVITY_RESTART_STATUS, state: 'started' });
    };
    try {
      if (abortController.signal.aborted) throw antigravityAbortError();
      if (shouldEndAgenticTurn?.()) endedByCaller = true;
      if (!endedByCaller) {
        const opened = sessionPrefix ? await openCheckpoint(sessionPrefix) : undefined;
        session = opened?.session;
        resume = opened?.resume;
        for (let continueNote: string | undefined; ;) {
          const dispatchesBefore = bridgeDispatches;
          try {
            lease = await leaseAntigravitySession({
              profile, apiKey, ...(resume && !continueNote ? { resumeId: resume.acpSessionId } : {}), tools: toolDefinitions,
              model: model.name, ...(effort ? { effort } : {}), signal: abortController.signal,
              deadlineAt: Date.now() + ANTIGRAVITY_STARTUP_TIMEOUT_MS,
            });
            if (resume && !continueNote && !lease.continued) log.warn('Antigravity CLI could not reopen the saved conversation; sending the full conversation');
            const { prompt, pictures, wireMessages } = await promptFor(lease, continueNote);
            const turn = new AntigravityAcpTurn({
              lease, account: !apiKey, rounds,
              tools: new Map(bridgeTools.map(tool => [tool.name, tool.handler])), onText, onToolBoundary,
            });
            activeTurn = turn;
            outcome = await observeSdkRequest(input, {
              adapter: 'antigravity-cli', operation: 'agy acp session/prompt',
              request: { model: model.name, ...(effort ? { effort } : {}), prompt, ...(pictures.length ? { pictures: pictures.length } : {}), maxTurns,
                conversation: lease.continued ? 'resumed' : 'new', tools: toolDefinitions },
              wireMessages: [...wireMessages],
            }, async () => {
              if (abortController.signal.aborted) turn.cancel();
              // Forget right before prompting: a turn cut by a crash is never resumed, and a turn that never started keeps it.
              if (session && !abortController.signal.aborted) {
                checkpointKept = false;
                await session.forget().catch(() => log.warn('Antigravity session checkpoint could not be cleared; a cut turn is still never resumed'));
              }
              return turn.run(prompt, pictures);
            });
            if (fatalError) throw fatalError;
            if (abortController.signal.aborted) throw antigravityAbortError();
            if (outcome.stopReason === 'cancelled' && !endedByCaller && !endSpawning && !handoffCalls.length) {
              throw antigravityProblem('agy_stopped');
            }
            if (!producedAssistantOutput && bridgeDispatches === 0 && !handoffCalls.length && !endedByCaller) {
              throw new Error('Antigravity CLI failed to complete a valid response: no assistant output or tool dispatch was returned.');
            }
            if (activeToolCount) {
              log.warn('Antigravity ended its turn while tool calls had no answer; the next turn starts from the saved chat', {
                conversationId, nodeId, toolCalls: activeToolCount });
              answersMissing = true;
              closingTools.abort();
              settlePendingTools(OWN_TEXTS['tool-answer-unknown']);
            }
            break;
          } catch (error) {
            const wait = restartAllowed() ? restarts.next(error, { answered: activeTurn?.answered ?? false, stepDone: bridgeDispatches > dispatchesBefore }) : undefined;
            if (wait !== undefined) {
              await leaveFailedSession(error);
              continueNote = antigravityContinueNote(error);
              await pauseBeforeRestart(wait);
              continue;
            }
            closingTools.abort();
            refused = refusedByGoogle(error);
            if (fatalError) throw fatalError;
            if (abortController.signal.aborted) throw antigravityAbortError();
            // Plain handoffs need normal native finalization. Keep protocol,
            // deadline and provider failures instead of masking them as the
            // intentional cancel used by parallel spawn routing.
            if (finalizingPlainHandoff && !endedByCaller) throw error;
            if (!endSpawning && !handoffCalls.length && !endedByCaller) throw error;
            outcome = undefined;
            break;
          }
        }
        await waitForTools();
        flushText();
        settlePendingTools('tool cancelled');
        if (!lease) throw antigravityProblem('agy_stopped');
        const cleanEnd = (!endSpawning && !handoffCalls.length)
          || (finalizingPlainHandoff && handoffCalls.length === 1 && !rejectedPostHandoffTool);
        if (session && outcome?.stopReason === 'end_turn' && !endedByCaller && cleanEnd && !answersMissing && !fatalError) {
          try {
            const transcriptHistory = input.sessionHistoryMessages
              ? toApiMessages(transcript)
              : await hydrateRunResourceMedia(
                await adaptMediaInputsForModel(toApiMessages(transcript), model), nodeId, { conversationId, commitDurableMutation });
            await session.save({
              profileId: profile.id, acpSessionId: lease.sessionId, prefixHash: sessionPrefix!,
              seenMessageCount: historyMessages.length + transcriptHistory.length, leadingSystemMessageCount,
              historyHash: antigravityHistoryHash([...historyMessages, ...transcriptHistory], leadingSystemMessageCount),
            });
            keepLease = true;
          } catch {
            log.warn('Antigravity session checkpoint was not saved; the next turn sends the full conversation');
          }
        }
      }
    } finally {
      clearAllToolCallCancels();
      closingTools.abort();
      await watcher.stop();
      signal?.removeEventListener('abort', onExternalAbort);
      if (abortController.signal.aborted) stopTurn();
      await waitForTools();
      steering?.requeue();
      flushText();
      settlePendingTools('tool cancelled');
      // A continued session that never got this turn's prompt, and that agy left alone, still holds exactly the
      // conversation its kept checkpoint names.
      const untouched = Boolean(lease?.continued) && checkpointKept && !activeTurn?.prompted && !activeTurn?.failure && !fatalError;
      try { await lease?.release(keepLease || untouched, { refused }); } finally { await session?.release(); }
    }
    if (fatalError) throw fatalError;
    if (abortController.signal.aborted) throw antigravityAbortError();
    const finalToolCalls = handoffCalls.length ? handoffCalls.map(handoff => ({
      id: `call_${uuidv4()}`, type: 'function' as const,
      function: { name: handoff.name, arguments: JSON.stringify(handoff.args) },
    })) : undefined;
    if (finalToolCalls) recordMessage({ role: 'assistant', content: null, tool_calls: finalToolCalls });
    const usages = [...earlierUsage, ...outcome?.usage ?? []];
    const reported = usages.map(reportedAntigravityCounters);
    const mapped = usages.map(mapAntigravityUsage);
    const usageKnown = Boolean(outcome?.usageComplete) && earlierUsageComplete && mapped.every(Boolean);
    const usage = mapped.reduce<OpenAI.CompletionUsage>((sum, each) => ({
      prompt_tokens: sum.prompt_tokens + (each?.prompt_tokens ?? 0),
      completion_tokens: sum.completion_tokens + (each?.completion_tokens ?? 0),
      total_tokens: sum.total_tokens + (each?.total_tokens ?? 0),
      prompt_tokens_details: { cached_tokens: (sum.prompt_tokens_details?.cached_tokens ?? 0) + (each?.prompt_tokens_details?.cached_tokens ?? 0) },
      ...(sum.completion_tokens_details && each?.completion_tokens_details
        ? { completion_tokens_details: { reasoning_tokens: (sum.completion_tokens_details.reasoning_tokens ?? 0) + (each.completion_tokens_details.reasoning_tokens ?? 0) } }
        : {}),
    }), { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } });
    const length = outcome?.stopReason === 'max_tokens' || outcome?.stopReason === 'max_turn_requests';
    return {
      completion: {
        id: `antigravity_cli_${uuidv4()}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: model.name,
        choices: [{ index: 0, finish_reason: finalToolCalls ? 'tool_calls' : length ? 'length' : 'stop', logprobs: null,
          message: { role: 'assistant', content: resultText || null, refusal: null, ...(finalToolCalls ? { tool_calls: finalToolCalls } : {}) } }],
        ...(usageKnown && reported.length && Number.isSafeInteger(usage.total_tokens) ? { usage } : {}),
        ...(reported.length ? { flujo_antigravity_usage: { reported, complete: usageKnown } } : {}),
      },
      transcript, liveMessageId, contextUsage: null,
    };
  }
}
