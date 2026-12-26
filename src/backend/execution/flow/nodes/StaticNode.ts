// Local implementation of PocketFlow for debugging
import { levelForBatch } from '@/backend/execution/flow/approvalSetting';
import { askedAboutAction } from '@/backend/services/approvals/askedCall';
import { actionOfApp } from '@/backend/services/approvals/toolAction';
import type { AskedCall } from '@/shared/types/approval';
import { BaseNode } from '../pocketflow';
import { createLogger } from '@/utils/logger';
import { SharedState, StaticEntry, StaticNodeParams, ToolAnnotations, ERROR_ACTION, ErrorDetails, FINAL_RESPONSE_ACTION, HUMAN_APPROVAL_ACTION } from '../types';
import { FlujoChatMessage } from '@/shared/types/chat';
import { FlujoFunctionToolCall } from '@/shared/types/openai';
import { resolveRunVars, isValidRunVarName } from '@/utils/shared/resolveRunVars';
import { boundStaticText, staticResultJson, staticResultText, MAX_STATIC_ERROR_CHARS } from '@/utils/shared/staticToolResult';
import { resolveRunResourceRefs } from '../resolveRunResourceRefs';
import { mcpService } from '@/backend/services/mcp';
import { currentServerName } from '@/backend/services/mcp/appNames';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { serverConfigInUse } from '@/backend/services/mcp/retiringServers';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { cutOffResult } from '../pendingInputs';
import { toolEffect } from '../recoveryCheckpoint';
import { variablesSince } from '../recoveryRecord';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { applyPresetArguments, resolvePromptDynamicReferences } from '@/backend/utils/resolveDynamicReferences';
import { mergeToolParameterPresets } from '@/utils/shared/toolParameterPresets';
import { redactErrorDetails } from '../normalizeError';
import { combineAbortSignals } from '../combineAbortSignals';
import { getHarnessExecution, noteHarnessStandIn } from '@/backend/services/harness/executionScope';
import { runModelDecision } from '../decisionModel';
import { defaultConditionTarget, recordVariableSource, selectConditionedEdge } from '@/utils/shared/edgeConditions';
import {
  DEFAULT_DECISION_VARIABLE,
  MAX_DECISION_LOG,
  decisionVariableValue,
  selectDecisionRule,
  type DecisionRule,
} from '@/utils/shared/decisionRules';
import { HUMAN_GATE_APPROVED_RESULT, HUMAN_GATE_REJECTED_RESULT, HUMAN_GATE_TOOL_NAME } from '@/utils/shared/flowApproval';
import { mayUseTool } from '@/shared/utils/enabledTools';
import {
  PERSONA_MEMORY_GATEWAY_SERVER,
  executePersonaMemoryMaintenanceCommit,
} from '../handlers/personaMemoryGateway';

const log = createLogger('backend/flow/execution/nodes/StaticNode');
const ERROR_LEAD = 'Error: ';

/**
 * A real call follows the same approval rules as a call a model makes: the level of the
 * chat, the node's rule and the entry's flag. FLUJO's internal memory commit is not
 * a connected tool and has its own authority, so it is not asked about. A server that
 * cannot say a tool is read-only is treated as if it could change data.
 */
async function askedBefore(
  entry: { requireApproval?: boolean },
  toolName: string,
  serverName: string,
  args: Record<string, unknown>,
  sharedState: SharedState,
  node_params: StaticNodeParams | undefined,
): Promise<AskedCall | undefined> {
  if (serverName === PERSONA_MEMORY_GATEWAY_SERVER) return undefined;
  const { requireApprovalFor, requireApprovalForWrites } = node_params?.properties ?? {};
  const isNamed = entry.requireApproval === true || requireApprovalFor?.includes(toolName) === true;
  const actionNow = () => actionOfApp(serverName, toolName, args);
  const isStepRule = isNamed || (requireApprovalForWrites === true && !(await actionNow()).action.readOnly);
  return askedAboutAction(actionNow, levelForBatch(sharedState), sharedState, isStepRule);
}

/** What a server says about its tool. Nothing when it cannot be asked: the tool counts as one that may change something. */
async function toolHints(serverName: string, toolName: string): Promise<ToolAnnotations | undefined> {
  try {
    const listed = await mcpService.listServerTools(serverName);
    return listed.tools?.find((tool) => tool.name === toolName)?.annotations;
  } catch (error) {
    log.warn('Could not read tool hints', { serverName, toolName, error });
    return undefined;
  }
}

function setRuleVariable(sharedState: SharedState, name: string, value: string): void {
  sharedState.variables ??= {};
  Object.defineProperty(sharedState.variables, name, {
    value, configurable: true, enumerable: true, writable: true,
  });
  recordVariableSource(sharedState, name, 'rule');
}

/** Carry out a decision: its variables, the tool limit and the record of it. */
function applyDecision(rule: DecisionRule, sharedState: SharedState, nodeId: string, decisionVariable: string): void {
  for (const [name, value] of Object.entries(rule.set ?? {})) {
    if (!isValidRunVarName(name)) throw new Error(`Static node ${nodeId}: rule "${rule.id}" sets an invalid variable "${name}".`);
    setRuleVariable(sharedState, name, String(value));
  }
  setRuleVariable(sharedState, decisionVariable, decisionVariableValue(rule));
  sharedState.allowedToolNames = rule.allowTools ? [...rule.allowTools] : undefined;
  sharedState.decisionLog = [
    ...(sharedState.decisionLog ?? []),
    {
      nodeId,
      ruleId: rule.id,
      outcome: rule.outcome,
      ...(rule.reason ? { reason: rule.reason } : {}),
      ...(rule.allowTools ? { allowTools: [...rule.allowTools] } : {}),
      at: new Date().toISOString(),
      ...(sharedState.logicalRunId ? { runId: sharedState.logicalRunId } : {}),
    },
  ].slice(-MAX_DECISION_LOG);
  log.info('Decision', { nodeId, ruleId: rule.id, outcome: rule.outcome });
}

async function deliverResult(call: () => Promise<MCPServiceResponse>): Promise<MCPServiceResponse> {
  try {
    return await call();
  } catch (cause) {
    return { success: false, errorType: 'transport', error: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** What a call gave that had ended when FLUJO was closed, as the call itself would have given it. */
function resultInTalk(talk: FlujoChatMessage[], toolCallId: string): MCPServiceResponse | undefined {
  const result = talk.findLast((message) => message.role === 'tool' && message.tool_call_id === toolCallId);
  if (typeof result?.content !== 'string') return undefined;
  if (result.toolFailed && result.content.startsWith(ERROR_LEAD)) return { success: false, error: result.content.slice(ERROR_LEAD.length) };
  try {
    return { success: true, data: JSON.parse(result.content) };
  } catch {
    return result.toolFailed ? { success: false, error: result.content } : { success: true, data: result.content };
  }
}

/**
 * Static node (issue #358) — a non-LLM, pass-through node that
 * INJECTS pre-authored entries into the conversation when execution traverses
 * it, then hands off to its first successor unchanged.
 *
 * Unlike the SignalNode (which is deliberately transparent and must never touch
 * the conversation), the whole point of this node is to mutate
 * `sharedState.messages`, mechanically the way `StartNode.post` injects its
 * system message. Use it for few-shot scaffolding, canned instructions, or
 * pre-seeded tool-call/result pairs.
 *
 * Entry kinds:
 *  - `message`  → one message with the authored role/content.
 *  - `toolCall` → executes the connected MCP tool when `executionMode` is
 *    `real`, or uses the authored deterministic result for `mock`/legacy
 *    entries. It then appends a paired assistant tool-call and tool-result
 *    message. Well-formed pairing is mandatory, otherwise provider adapters
 *    reject the history — invalid `argumentsJson` therefore fails loudly. With
 *    `requireApproval`, a person decides on the call before it runs.
 *  - `humanGate` → the run waits for a person's decision, with no tool involved.
 *  - `modelDecision` → a model answers one typed question on the side. The answer goes
 *    into a run variable and never into the conversation.
 *
 * After the entries, a node can decide by fixed `rules`: the first that applies sets
 * the outcome, its variables and the tools later model steps may use. See
 * src/utils/shared/decisionRules.ts.
 *
 * Text fields support run variables/resources and dynamic @ references.
 * Real calls apply the connected server/node's hidden presets at dispatch.
 *
 * Re-entry (issue #381): by default the node appends on every traversal; with
 * `injectOnce: true` it injects only once per **logical run**. The dedupe key is
 * `(sharedState.logicalRunId, nodeId)`, stored in `sharedState.staticInjected`, so
 * an approval/debug resume of the same run does not re-inject while a new user turn
 * (new logical run) does. Subflow runs carry their own SharedState and therefore
 * their own markers. See docs/features/flows/static-node.md#re-entry-semantics.
 */
export class StaticNode extends BaseNode<
  StaticNodeParams,
  SharedState,
  { entries: StaticEntry[]; injectOnce: boolean },
  Record<string, never>
> {
  async prep(
    _sharedState: SharedState,
    node_params?: StaticNodeParams
  ): Promise<{ entries: StaticEntry[]; injectOnce: boolean }> {
    const entries = Array.isArray(node_params?.properties?.entries)
      ? (node_params!.properties!.entries as StaticEntry[])
      : [];
    const injectOnce = node_params?.properties?.injectOnce === true;
    log.info('prep() started', { nodeId: node_params?.id, entryCount: entries.length, injectOnce });
    return { entries, injectOnce };
  }

  async execCore(): Promise<Record<string, never>> {
    // No work: the injection happens in post(), where run context is in scope.
    return {};
  }

  async post(
    prepResult: { entries: StaticEntry[]; injectOnce: boolean },
    _execResult: unknown,
    sharedState: SharedState,
    node_params?: StaticNodeParams
  ): Promise<string> {
    let action: string | undefined;
    try {
      return action = await this.runEntries(prepResult, sharedState, node_params);
    } finally {
      if (action !== HUMAN_APPROVAL_ACTION) sharedState.staticHold = undefined;
    }
  }

  private async runEntries(
    prepResult: { entries: StaticEntry[]; injectOnce: boolean },
    sharedState: SharedState,
    node_params?: StaticNodeParams
  ): Promise<string> {
    const nodeId = node_params?.id || 'unknown';
    log.info('post() started', { nodeId, entryCount: prepResult.entries.length });

    // "Once" means once per logical run (one user turn), not once per conversation:
    // the marker stores the run that injected, so a persisted map from an earlier turn
    // can never suppress this run's injection.
    const runId = sharedState.logicalRunId ?? 'no-run';
    const alreadyInjected = sharedState.staticInjected?.[nodeId] === runId;
    // A person's decision resumes this node at the entry that waited for it. A hold
    // with no decision asks again rather than assuming. This cannot compare run ids:
    // resuming after a decision starts a new logical run. A new user turn clears it.
    const decided = sharedState.staticHold?.nodeId === nodeId && sharedState.staticHold.decision
      ? sharedState.staticHold
      : undefined;
    sharedState.staticHold = undefined;
    const referenceContext = {
      conversationId: sharedState.conversationId,
      flowId: sharedState.flowId,
      nodeId,
    };
    const resolveRunText = async (value: string): Promise<string> =>
      sharedState.executionExtensionContext ? (value ?? '') : resolveRunResourceRefs(
        resolveRunVars(value ?? '', sharedState.variables),
        sharedState.ephemeral ? undefined : sharedState.conversationId,
        sharedState.emit,
        { nodeId },
        sharedState,
      );
    const resolve = async (value: string): Promise<string> => {
      const text = await resolveRunText(value);
      return sharedState.executionExtensionContext ? text : String(await resolvePromptDynamicReferences(text, referenceContext));
    };

    if (prepResult.injectOnce && alreadyInjected && !decided) {
      log.info('injectOnce: skipping repeat injection', { nodeId });
    } else if (prepResult.entries.length > 0) {
      if (!Array.isArray(sharedState.messages)) {
        sharedState.messages = [];
      }

      const variablesBefore = { ...sharedState.variables };
      const messages: FlujoChatMessage[] = [];
      const giveMessages = () => sharedState.messages.push(...messages.splice(0));
      const addToolCall = (toolCall: FlujoFunctionToolCall, mcpCall?: { serverName: string; toolName: string }) => messages.push({
        role: 'assistant',
        content: '',
        tool_calls: [toolCall],
        ...(mcpCall ? { mcpToolCalls: { [toolCall.id]: mcpCall } } : {}),
        id: crypto.randomUUID(),
        timestamp: Date.now(),
      } as FlujoChatMessage);
      const holdForPerson = (
        entryIndex: number,
        toolCall: FlujoFunctionToolCall,
        mcpCall?: { serverName: string; toolName: string },
        asks?: AskedCall,
      ): string => {
        addToolCall(toolCall, mcpCall);
        giveMessages();
        sharedState.staticHold = {
          nodeId, entryIndex, toolCallId: toolCall.id, argumentsJson: toolCall.function.arguments,
        };
        sharedState.pendingToolCalls = [{ ...toolCall, asks }];
        log.info('Waiting for a person', { nodeId, entryIndex });
        return HUMAN_APPROVAL_ACTION;
      };
      const answerHold = (toolCallId: string, content: string) => messages.push({
        role: 'tool', tool_call_id: toolCallId, content, ...(content === HUMAN_GATE_REJECTED_RESULT ? { toolFailed: true } : {}), id: crypto.randomUUID(), timestamp: Date.now(),
      } as FlujoChatMessage);
      const stopAfterRejection = async (rejectedText: string | undefined): Promise<string> => {
        const output = boundStaticText(await resolve(rejectedText ?? 'Not approved.'));
        messages.push({ role: 'assistant', content: output, id: crypto.randomUUID(), timestamp: Date.now() } as FlujoChatMessage);
        sharedState.messages.push(...messages);
        sharedState.lastResponse = output;
        return FINAL_RESPONSE_ACTION;
      };
      const validateRejectOptions = (entry: { onReject?: unknown }) => {
        if (entry.onReject !== undefined && entry.onReject !== 'stop' && entry.onReject !== 'continue') {
          throw new Error(`Static node ${nodeId}: onReject must be stop or continue.`);
        }
      };

      for (let entryIndex = decided?.entryIndex ?? 0; entryIndex < prepResult.entries.length; entryIndex++) {
        const entry = prepResult.entries[entryIndex];
        const heldHere = decided?.entryIndex === entryIndex ? decided : undefined;

        if (entry.kind === 'modelDecision') {
          if (!entry.boundModel || !entry.captureVariable || !isValidRunVarName(entry.captureVariable)) {
            throw new Error(`Static node ${nodeId}: a model decision needs a model and a valid capture variable.`);
          }
          const failure = await runModelDecision(entry, sharedState, nodeId, [...sharedState.messages, ...messages]);
          if (failure || sharedState.isCancelled || sharedState.abortSignal?.aborted) {
            // Carrying on would treat an unchecked message as a checked one.
            const message = failure
              ? `The check "${entry.captureVariable}" in this flow gave no usable answer (${failure}).`
              : 'Execution cancelled.';
            sharedState.messages.push(...messages);
            sharedState.lastResponse = {
              success: false,
              error: message,
              errorDetails: { message, type: 'flow_error', code: failure ? 'decision_model_failed' : 'static_tool_cancelled' },
            };
            return ERROR_ACTION;
          }
          continue;
        }

        if (entry.kind === 'humanGate') {
          validateRejectOptions(entry);
          const gateVariable = entry.captureVariable?.trim();
          if (gateVariable && !isValidRunVarName(gateVariable)) {
            throw new Error(`Static node ${nodeId}: invalid capture variable "${gateVariable}".`);
          }
          // An evaluation has nobody to ask, and nothing it does has a real effect.
          if (getHarnessExecution()) { noteHarnessStandIn(`person:${nodeId}`, { outcome: 'approved' }); continue; }
          if (!heldHere) {
            const text = (await resolve(entry.text ?? '')).trim();
            if (!text) throw new Error(`Static node ${nodeId}: a human gate entry requires text.`);
            return holdForPerson(entryIndex, {
              id: `call_static_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
              type: 'function',
              function: { name: HUMAN_GATE_TOOL_NAME, arguments: JSON.stringify({ text }) },
            });
          }
          const approved = heldHere.decision === 'approved';
          answerHold(heldHere.toolCallId, approved ? HUMAN_GATE_APPROVED_RESULT : HUMAN_GATE_REJECTED_RESULT);
          if (gateVariable) {
            sharedState.variables ??= {};
            Object.defineProperty(sharedState.variables, gateVariable, {
              value: approved ? 'approved' : 'rejected', configurable: true, enumerable: true, writable: true,
            });
            recordVariableSource(sharedState, gateVariable, 'person');
          }
          if (!approved && (entry.onReject ?? 'stop') === 'stop') return stopAfterRejection(entry.rejectedText);
          continue;
        }

        if (entry.kind === 'message') {
          let content = await resolve(entry.content);
          const media: ModelMediaPart[] = [];
          for (const attachment of entry.attachments ?? []) {
            if (
              attachment.type === 'document'
              && typeof attachment.content === 'string'
              && !attachment.content.startsWith('data:')
            ) {
              const documentText = await resolve(attachment.content);
              content += `${content ? '\n\n' : ''}[DOCUMENT${attachment.originalName ? `: ${attachment.originalName}` : ''}]\n${documentText}`;
              continue;
            }

            const match = /^data:([^;,]+);base64,([\s\S]*)$/.exec(attachment.content ?? '');
            if (!match) continue;
            media.push({
              type: attachment.type === 'document' ? 'file' : attachment.type,
              mimeType: attachment.mimeType || match[1],
              data: match[2],
              name: attachment.originalName,
              transcript: attachment.transcript,
            });
          }
          messages.push({
            role: entry.role,
            content,
            ...(media.length > 0 ? { media } : {}),
            id: crypto.randomUUID(),
            timestamp: Date.now(),
          } as FlujoChatMessage);
          continue;
        }

        if (entry.kind === 'toolCall') {
          const toolName = (entry.toolName ?? '').trim();
          if (!toolName) {
            throw new Error(`Static node ${nodeId}: a tool-call entry requires a tool name.`);
          }
          validateRejectOptions(entry);
          if (entry.requireApproval === true && entry.executionMode !== 'real') {
            throw new Error(`Static node ${nodeId}: requireApproval requires a real tool call.`);
          }
          // After a decision, run exactly what the person saw, not a fresh rendering.
          let argumentsJson = heldHere?.argumentsJson
            ?? ((await resolveRunText(entry.argumentsJson ?? '')).trim() || '{}');
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(argumentsJson) as Record<string, unknown>;
          } catch {
            throw new Error(
              `Static node ${nodeId}: tool-call entry for "${toolName}" has invalid JSON arguments.`
            );
          }
          if (!sharedState.executionExtensionContext && !heldHere) {
            // Resolve JSON values after parsing so quotes and nested structures
            // remain valid; hidden preset values are added only at dispatch.
            const resolvedArgs = await resolvePromptDynamicReferences(args, {
              ...referenceContext, appId: (entry.serverName ?? '').trim() || undefined,
            }) as Record<string, unknown>;
            if (JSON.stringify(resolvedArgs) !== JSON.stringify(args)) argumentsJson = JSON.stringify(resolvedArgs);
            args = resolvedArgs;
          }

          const toolCallId = heldHere?.toolCallId ?? `call_static_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
          const toolCall: FlujoFunctionToolCall = {
            id: toolCallId,
            type: 'function',
            function: { name: toolName, arguments: argumentsJson },
          };

          const executionMode = entry.executionMode === 'real' ? 'real' : 'mock';
          const serverName = await currentServerName((entry.serverName ?? '').trim());
          const captureVariable = entry.captureVariable?.trim();
          if (captureVariable && !isValidRunVarName(captureVariable)) {
            throw new Error(`Static node ${nodeId}: invalid capture variable "${captureVariable}".`);
          }
          if (entry.onError !== undefined && entry.onError !== 'continue' && entry.onError !== 'fail') {
            throw new Error(`Static node ${nodeId}: onError must be continue or fail.`);
          }
          if (entry.onError === 'fail' && executionMode !== 'real') {
            throw new Error(`Static node ${nodeId}: fail policy requires a real tool call.`);
          }
          if (entry.resultFormat !== undefined && entry.resultFormat !== 'text' && entry.resultFormat !== 'json') {
            throw new Error(`Static node ${nodeId}: resultFormat must be text or json.`);
          }
          const asks = !heldHere && executionMode === 'real' ? await askedBefore(entry, toolName, serverName, args, sharedState, node_params) : undefined;
          if (heldHere || asks) {
            if (!heldHere) {
              return holdForPerson(entryIndex, toolCall, serverName ? { serverName, toolName } : undefined, asks);
            }
            if (heldHere.decision === 'rejected') {
              answerHold(toolCallId, heldHere.began ? cutOffResult('reject').toolResult : HUMAN_GATE_REJECTED_RESULT);
              if ((entry.onReject ?? 'stop') === 'stop') return stopAfterRejection(entry.rejectedText);
              continue;
            }
          }

          let resultContent = executionMode === 'mock' ? await resolve(entry.result ?? '') : '';
          let resultValue: unknown = resultContent;
          let resultDelivered = false;
          let toolFailed = false;
          const ended = heldHere?.decision === 'ended' ? resultInTalk(sharedState.messages, toolCallId) : undefined;
          let failure: ErrorDetails | undefined;

          let hasEnded: (() => Promise<void>) | undefined;
          if (heldHere?.decision === 'happened') {
            resultContent = cutOffResult('happened').toolResult;
            resultValue = resultContent;
          } else if (executionMode === 'real') {
            if (sharedState.isCancelled || sharedState.abortSignal?.aborted) {
              sharedState.messages.push(...messages);
              sharedState.lastResponse = { success: false, error: 'Execution cancelled.', errorDetails: {
                message: 'Execution cancelled.', type: 'mcp_service_error', code: 'static_tool_cancelled',
              } };
              return ERROR_ACTION;
            }
            if (!serverName) {
              throw new Error(`Static node ${nodeId}: real tool call "${toolName}" requires an MCP server.`);
            }
            const makeCall = ended ? async () => ended : serverName === PERSONA_MEMORY_GATEWAY_SERVER
              ? () => deliverResult(() => executePersonaMemoryMaintenanceCommit(toolName, args, {
                  variables: sharedState.variables,
                  conversationId: sharedState.conversationId,
                  executionAuthority: sharedState.executionAuthority,
                  personaAttribution: sharedState.personaAttribution,
                }))
              : await (async () => {
                  const binding = node_params?.properties?.mcpNodes?.find(
                    (candidate) => candidate.properties?.boundServer === serverName,
                  );
                  if (!binding || !mayUseTool(binding.properties.enabledTools, toolName)) {
                    throw new Error(
                      `Static node ${nodeId}: real tool call "${toolName}" is not enabled on its connected MCP server "${serverName}".`,
                    );
                  }
                  // Register the connected MCP node's roots before dispatch, matching
                  // Process-node tool preparation. This makes both roots/list and the
                  // built-in filesystem/bash confinement see the authored overlay even
                  // when a Static node is the first consumer to touch the server.
                  mcpService.setNodeRoots(serverName, binding.id, binding.properties.roots);
                  const serverConfigs = await mcpService.loadServerConfigs();
                  if (!Array.isArray(serverConfigs)) {
                    throw new Error(`Static node ${nodeId}: could not load MCP parameter presets for "${serverName}".`);
                  }
                  const serverConfig = serverConfigInUse(serverConfigs, serverName);
                  const effectiveArgs = await applyPresetArguments(args, mergeToolParameterPresets(
                    serverConfig?.toolParameterPresets,
                    binding.properties.toolParameterPresets,
                    toolName,
                  ), { ...referenceContext, appId: serverName });
                  const callArguments = [
                    serverName,
                    toolName,
                    effectiveArgs,
                    binding.properties.toolTimeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
                    undefined,
                    binding.id,
                  ] as const;
                  const extensionContext = sharedState.executionExtensionContext;
                  return () => extensionContext
                    ? deliverResult(async () => mcpService.callTool(...callArguments,
                        combineAbortSignals(sharedState.abortSignal,
                          (await import('@/backend/execution/extensions')).executionExtensionSignal(extensionContext)),
                        'host', undefined, undefined, extensionContext))
                    : deliverResult(() => withToolCallOfRun(
                      { toolCallId, conversationId: sharedState.conversationId, runId: sharedState.logicalRunId, node: { nodeId } },
                      () => mcpService.callTool(...callArguments, sharedState.abortSignal, 'host', undefined,
                        sharedState.conversationId ? { conversationId: sharedState.conversationId } : undefined)));
                })();
            const effect = ended || serverName === PERSONA_MEMORY_GATEWAY_SERVER
              ? undefined : toolEffect(toolCall, await toolHints(serverName, toolName));
            if (effect && !effect.readOnly) {
              if (!heldHere) addToolCall(toolCall, { serverName, toolName });
              const writeDown = async (phase: 'before' | 'completed') => {
                giveMessages();
                sharedState.staticHold = {
                  nodeId, entryIndex, toolCallId, argumentsJson, began: true, ...(phase === 'completed' ? { decision: 'ended' } : {}),
                };
                await sharedState.record?.toolCalls([toolCall], phase, {
                  effects: [effect], remembers: { ...variablesSince(variablesBefore, sharedState), staticHold: sharedState.staticHold },
                });
              };
              await writeDown('before');
              hasEnded = () => writeDown('completed');
            }
            const callResult = await makeCall();
            resultValue = callResult.success ? callResult.data ?? null : { success: false, error: callResult.error, errorType: callResult.errorType };
            resultDelivered = callResult.success;
            resultContent = callResult.success
              ? JSON.stringify(callResult.data ?? null)
              : `${ERROR_LEAD}${callResult.error || `Tool ${toolName} failed`}`;
            // MCP delivery success is distinct from a tool-level isError flag.
            // Never infer failure from exitCode, stderr or arbitrary application JSON.
            const toolError = callResult.success && !!callResult.data && typeof callResult.data === 'object'
              && (callResult.data as Record<string, unknown>).isError === true;
            toolFailed = !callResult.success || toolError;
            const cancelled = sharedState.isCancelled || sharedState.abortSignal?.aborted;
            if ((toolFailed && entry.onError === 'fail') || cancelled) {
              const code = cancelled ? 'static_tool_cancelled' : toolError ? 'static_mcp_tool_error'
                : callResult.errorType === 'timeout' ? 'static_mcp_timeout'
                : callResult.errorType === 'cancelled' ? 'static_tool_cancelled' : 'static_mcp_service_error';
              const reason = cancelled ? 'Execution cancelled.'
                : toolError ? staticResultText(callResult.data) || 'MCP tool returned isError: true'
                : callResult.error || 'MCP service failed';
              const message = boundStaticText(`Static ${serverName}/${toolName}: ${reason}`, MAX_STATIC_ERROR_CHARS);
              failure = {
                message: boundStaticText(String(redactErrorDetails({ message })?.message ?? 'Static MCP call failed.'), MAX_STATIC_ERROR_CHARS),
                type: !cancelled && toolError ? 'mcp_tool_error' : 'mcp_service_error',
                code,
                name: boundStaticText(toolName, 200),
                param: boundStaticText(serverName, 200),
                ...(callResult.errorType === 'timeout' || callResult.errorType === 'server-gone' ? { app: { kind: 'app-silent', app: boundStaticText(serverName, 200) } } : {}),
                status: callResult.statusCode,
              };
            }
          }

          if (captureVariable) {
            // Mock JSON captures preserve authored JSON when parseable; ordinary
            // mock text becomes a JSON string. The injected mock remains unchanged.
            if (executionMode === 'mock' && entry.resultFormat === 'json') {
              try { resultValue = JSON.parse(resultContent); } catch { resultValue = resultContent; }
            }
            sharedState.variables ??= {};
            const captured = entry.resultFormat === 'json'
              ? staticResultJson(resultValue)
              : executionMode === 'mock' || !resultDelivered ? boundStaticText(resultContent) : staticResultText(resultValue);
            Object.defineProperty(sharedState.variables, captureVariable, {
              value: captured, configurable: true, enumerable: true, writable: true,
            });
            // A mock result is authored text that can repeat a model's words.
            recordVariableSource(sharedState, captureVariable, executionMode === 'real' ? 'tool' : 'model');
          }

          // The conversation already holds a call that waited for a person or was written down before it ran.
          if (!heldHere && !hasEnded) addToolCall(toolCall, serverName ? { serverName, toolName } : undefined);
          if (!ended) messages.push({
            role: 'tool',
            tool_call_id: toolCallId,
            content: resultContent,
            ...(toolFailed ? { toolFailed: true } : {}),
            id: crypto.randomUUID(),
            timestamp: Date.now(),
          } as FlujoChatMessage);
          await hasEnded?.();
          if (failure) {
            sharedState.messages.push(...messages);
            sharedState.lastResponse = { success: false, error: failure.message, errorDetails: failure };
            return ERROR_ACTION;
          }
          continue;
        }

        throw new Error(`Static node ${nodeId}: unknown entry kind.`);
      }

      sharedState.messages.push(...messages);
      // Drop markers left by earlier logical runs while writing this one, so the map
      // cannot grow unbounded over a long conversation.
      const markers = new Map<string, string>();
      for (const [id, marker] of Object.entries(sharedState.staticInjected ?? {})) {
        if (marker === runId) markers.set(id, marker);
      }
      markers.set(nodeId, runId);
      sharedState.staticInjected = Object.fromEntries(markers);
      log.info('Injected static messages', { nodeId, messageCount: messages.length });
    }

    const rules = node_params?.properties?.rules;
    if (Array.isArray(rules) && rules.length > 0) {
      const decisionVariable = node_params?.properties?.decisionVariable?.trim() || DEFAULT_DECISION_VARIABLE;
      if (!isValidRunVarName(decisionVariable)) {
        throw new Error(`Static node ${nodeId}: invalid decision variable "${decisionVariable}".`);
      }
      const rule = selectDecisionRule(rules, sharedState.messages, sharedState);
      if (!rule) {
        // Carrying on would allow whatever comes next without anyone having decided.
        const message = `No decision rule applies in step "${node_params?.properties?.name || nodeId}".`;
        log.warn(message, { nodeId });
        sharedState.lastResponse = {
          success: false,
          error: message,
          errorDetails: { message, type: 'flow_error', code: 'decision_no_rule' },
        };
        return ERROR_ACTION;
      }
      applyDecision(rule, sharedState, nodeId, decisionVariable);
    }

    if (typeof node_params?.properties?.outputTemplate === 'string') {
      // Captured tool data is literal output, never another template. Resolve
      // authored resource/dynamic references before inserting run variables.
      const authored = node_params.properties.outputTemplate;
      const resourceText = sharedState.executionExtensionContext ? authored : await resolveRunResourceRefs(
        authored, sharedState.ephemeral ? undefined : sharedState.conversationId,
        sharedState.emit, { nodeId }, sharedState,
      );
      const referenceText = sharedState.executionExtensionContext ? resourceText
        : String(await resolvePromptDynamicReferences(resourceText, referenceContext));
      const output = boundStaticText(resolveRunVars(referenceText, sharedState.variables));
      sharedState.lastResponse = output;
      sharedState.messages.push({ role: 'assistant', content: output, id: crypto.randomUUID(), timestamp: Date.now() } as FlujoChatMessage);
    }

    // Conditions see this node's own result, because they run after its entries.
    const edgeConditions = node_params?.edgeConditions;
    if (edgeConditions && Object.keys(edgeConditions).length > 0) {
      const routed = selectConditionedEdge(
        node_params?.orderedOutgoingEdges ?? Array.from(this.successors.keys()),
        edgeConditions,
        sharedState.messages,
        defaultConditionTarget('static'),
        sharedState,
      );
      log.info('Static node routing by edge condition', { nodeId, edgeId: routed });
      return routed ?? FINAL_RESPONSE_ACTION;
    }

    // Pass through to the first successor.
    const actions = this.successors instanceof Map
      ? Array.from(this.successors.keys())
      : Object.keys(this.successors || {});
    return actions.length > 0 ? actions[0] : FINAL_RESPONSE_ACTION;
  }

  _clone(): BaseNode {
    return new StaticNode();
  }
}
