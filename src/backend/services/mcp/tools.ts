import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { assertBundledFlujoWorkloadEffectCurrent, BundledFlujoWorkloadError } from '../security/bundledFlujoWorkload';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createLogger } from "@/utils/logger";
import { normalizeToolArguments } from "./toolArguments";
import { brokeDuringRequest, mcpProtocolError, isMcpRequestTimeout, mcpErrorStatus } from "./protocolErrors";
import { resolveGlobalVars } from "@/backend/utils/resolveGlobalVars";
import {
  MCPToolResponse as ToolResponse,
  MCPServiceResponse,
} from "@/shared/types/mcp";
import { classifyToolCallResult } from "@/shared/types/mcp/tasks";
import { isNegotiatingClient } from "./negotiatingClient";
import {
  buildTaskAugmentation,
  decideTaskAugmentation,
  extensionDispatchOptions,
} from "./tasksProtocol";
import { getTasksExtensionSession, TasksExtensionRequestTimeoutError } from './tasksExtensionSession';
import { getElicitationContext } from './elicitationContext';
import { runRemoteTaskLifecycle } from "./clientTasks";
import { resolveServerIdentity } from "./remoteTaskStore";
import { liveClient } from "./serviceRegistries";
import {
  checkToolCallVisibility,
  filterToolsForAudience,
  ToolCallSource,
  fillsGlobalVariables,
  ToolListAudience,
} from "./appsProtocol";
import {
  getExternalAuthorizationStatus,
  invalidateExternalAuthorizationStatus,
  serverSupportsExternalAuthorization,
} from "./externalAuthorization";
import { parseStdioOAuthRevocation } from "mcp-stdio-oauth/protocol";
import { stampMcpAppOwnerScope } from "@/shared/utils/mcpAppOwnerScope";
import { listCompleteTools } from './toolDiscovery';
import { assertMcpIsolationDispatch, getManagedMcpIsolation } from './isolation';
import { SharedValueWaitsError } from '@/backend/services/sharedValues/agreedPlaces';
import { approvalRefusal, GlobalVariableNotSentError, goesToApp, refuseGlobalVariables } from './valueForServer';
import { McpIsolationError } from '../security/isolatedMcp';
import { TrustedHostMcpError } from '../security/trustedHostMcp';
import { getManagedTrustedHost } from './trustedHost';
import type { ToolCallFolders } from './roots';
import { lineBrokeMessage, MAX_TIMEOUT_MS, serverGoneMessage, toolTimeoutMessage } from './toolTimeout';
import { watchServerLife } from './serverSignOfLife';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import { stoppedCallText, withOutput } from '@/shared/utils/stoppedCall';
import { signInRefusal, wantsSignIn } from './missingSignIn';
import {
  BrokenRemoteAppCallError,
  callAppThere,
  hasResumedLinkedAppCall,
  RemoteAppCallTimedOutError,
} from '@/backend/services/fleet/callAppThere';
import { FleetError } from '@/backend/services/fleet/errors';
import { linkedMachineMark } from '@/backend/services/fleet/fleetCaller';
import { FleetModelError } from '@/backend/services/model/adapters/fleetModelError';
import { keepFilesOfCall, type KeptCall } from '@/backend/services/earlierFiles/filesOfCall';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { readFilesOfResult } from '@/backend/services/chatAttachments/filesOfResult';
import { workerToolPlaces } from './workerToolPlaces';
import { ownToolCallInFlight } from './toolCallsInFlight';
import {
  assertExecutionToolDispatch,
  assertExecutionExtensionCurrent,
  executionToolRequestMeta,
  executionExtensionSignal,
  normalizeExecutionToolArguments,
  validateExecutionToolResult,
  isProtectedExecutionServer,
  ExecutionExtensionError,
  type ExecutionExtensionContext,
} from '@/backend/execution/extensions';
import { appGone } from './appRefusals';

const log = createLogger("backend/services/mcp/tools");

/** Progress update forwarded from an MCP server during a long-running tool call. */
export interface ToolCallProgress {
  progress: number;
  total?: number;
  message?: string;
}

/**
 * List tools available from an MCP server
 */
export async function listServerTools(
  client: Client | undefined,
  serverName: string,
  audience: ToolListAudience = "model",
  cursor?: string,
): Promise<{ tools: ToolResponse[]; nextCursor?: string; error?: string }> {
  log.debug("Entering listServerTools method");
  if (!client) {
    log.warn(`Server ${serverName} not connected`);
    return { tools: [], error: "Server not connected" };
  }

  try {
    log.info(`Listing tools for server ${serverName}`);
    const options = getManagedTrustedHost(client.transport) ? { timeout: 180_000 } : undefined;
    const response = cursor === undefined ? await listCompleteTools(client, options)
      : isNegotiatingClient(client) ? await client.listTools({ cursor }, options)
      // SDK1 listTools replaces its validator cache with a single page. Raw
      // validated cursor reads preserve the already complete dispatch cache.
      : await client.request({ method: 'tools/list', params: { cursor } }, ListToolsResultSchema, options);
    const tools = response.tools.map((tool) => ({
      // Preserve the complete SDK-validated definition so newer standard
      // display and execution metadata (title, icons, outputSchema, execution)
      // reaches host UIs without requiring another lossy mapping update. The
      // explicit fallbacks retain FLUJO's existing behavior for older servers.
      ...tool,
      description: tool.description || "",
      inputSchema: tool.inputSchema || { type: "object" },
    })) as ToolResponse[];

    const visibleTools = filterToolsForAudience(tools, audience);
    log.verbose(`Processed tools for ${audience} audience:`, visibleTools);
    return { tools: visibleTools, ...(response.nextCursor === undefined ? {} : { nextCursor: response.nextCursor }) };
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    log.warn(`Failed to list tools for server ${serverName}:`, error);
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";

    return {
      tools: [],
      error: errorMessage.includes("Connection timeout")
        ? errorMessage
        : `Failed to list tools: ${errorMessage}`,
    };
  }
}

/**
 * Call a tool on an MCP server with support for progress tracking.
 *
 * Timeout semantics: `timeout` is in SECONDS; `-1` or `undefined` means no timeout.
 * The timeout is enforced by the SDK itself (via RequestOptions), NOT wrapped here:
 * the SDK arms a 60s timer for every request when none is given and rejects with
 * McpError -32001, so a local Promise.race could only ever *shorten* that window,
 * never extend it — which is exactly the bug this replaces. "No timeout" is passed
 * as the setTimeout ceiling because the SDK has no off switch for its timer. Instead,
 * `watchServerLife` ends a call whose server is gone or stopped answering. A call of a
 * run comes here without a timeout: `withToolCallInFlight` keeps its limit, because
 * that one can stand still while the server waits for a person.
 *
 * Progress: passing `onprogress` makes the SDK attach its own `_meta.progressToken`
 * (the JSON-RPC request id) and register a handler for it — which is also what makes
 * `resetTimeoutOnProgress` work, so a long-running-but-alive tool that reports
 * progress keeps its finite timeout from firing. Server progress notifications are
 * forwarded to `onProgress` (the flow engine turns them into live execution events).
 */
export async function callTool(
  client: Client | undefined,
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  timeout?: number,
  onProgress?: (progress: ToolCallProgress) => void,
  signal?: AbortSignal,
  source: ToolCallSource = "host",
  callerNodeId?: string,
  ownerScope?: string,
  executionExtensionContext?: ExecutionExtensionContext,
  verifyProtectedRecipient?: () => Promise<void>,
  trustedConversationId?: string,
  folders: ToolCallFolders & { runPass?: string } = {},
  remoteApp?: { relay: { machineId: string; server: string }; connect: () => Promise<Client | undefined> },
): Promise<MCPServiceResponse> {
  const originatingInputContext = trustedConversationId ? getElicitationContext(serverName) : undefined;
  log.debug("Entering callTool method");
  if (!client && !(remoteApp && hasResumedLinkedAppCall(remoteApp.relay, trustedConversationId, toolName))) {
    log.warn(`Server ${serverName} not found`);
    return {
      success: false,
      ...appGone(serverName),
      errorType: 'server-gone',
      statusCode: 404,
    };
  }

  const timeoutMs =
    timeout !== undefined && timeout > 0
      ? Math.min(timeout * 1000, MAX_TIMEOUT_MS)
      : MAX_TIMEOUT_MS;
  const isolated = Boolean(client && getManagedMcpIsolation(client.transport));
  const trustedHost = Boolean(client && getManagedTrustedHost(client.transport));
  let modernTaskCall = false;
  let giveBackPlace: (() => void) | undefined;
  const serverGone = new AbortController();
  let life: ReturnType<typeof watchServerLife> | undefined;
  let keptFiles: KeptCall | undefined;
  let offered: ToolResponse[] | undefined;
  const ownCall = ownToolCallInFlight();
  /** An MCP App gets the bytes it asked for. */
  const readable = async (answer: unknown) => source === 'app' ? answer
    : readFilesOfResult(answer as CallToolResult, { isPassedOn: source === 'relay' });
  let output = '';

  try {
    const privateExecution = Boolean(executionExtensionContext) || isProtectedExecutionServer(serverName);
    if (privateExecution) await assertExecutionToolDispatch(executionExtensionContext, serverName, source);
    if (remoteApp && !privateExecution && !isolated && !trustedHost) {
      const outcome = await callAppThere({
        relay: remoteApp.relay,
        toolName,
        timeoutMs,
        hasInFlightLimit: Boolean(ownCall),
        onProgress: (progress) => {
          ownCall?.restartLimit();
          if (progress.message) output = withOutput(output, progress.message);
          onProgress?.(progress);
        },
        signal,
        conversationId: trustedConversationId,
        prepare: async () => {
          const activeClient = client ?? await remoteApp.connect();
          if (!activeClient) {
            return {
              kind: 'refused',
              response: { success: false, ...appGone(serverName), errorType: 'server-gone', statusCode: 404 },
            };
          }
          if (source === "app" || source === "model") {
            const listed = await listServerTools(activeClient, serverName, "all");
            if (listed.error) {
              if (wantsSignIn(activeClient, new Error(listed.error))) {
                return { kind: 'refused', response: signInRefusal(serverName, toolName) };
              }
              return {
                kind: 'refused',
                response: {
                  success: false,
                  error: `Could not verify MCP App access to tool '${toolName}' on '${serverName}': ${listed.error}`,
                  errorType: "tool-authorization-list",
                  statusCode: 502,
                },
              };
            }
            offered = listed.tools;
            const access = checkToolCallVisibility(offered, serverName, toolName, source);
            if (!access.allowed) {
              log.warn(`Rejected ${source} tool call: ${access.error}`);
              return { kind: 'refused', response: { success: false, error: access.error, statusCode: access.statusCode } };
            }
          }
          const resolvedArgs = !fillsGlobalVariables(source) ? args : await resolveGlobalVars(args, await goesToApp(serverName));
          const argsRecord = typeof resolvedArgs === "object" && resolvedArgs !== null
            ? (resolvedArgs as Record<string, unknown>)
            : {};
          const normalizedArgs = normalizeToolArguments(argsRecord);
          const fleetCaller = linkedMachineMark();
          const params = {
            name: toolName,
            arguments: normalizedArgs,
            ...(callerNodeId || ownerScope || folders.cwd || folders.roots || folders.runPass || fleetCaller
              ? {
                  _meta: {
                    flujo: {
                      ...(callerNodeId ? { callerNodeId } : {}),
                      ...(ownerScope ? { ownerScope } : {}),
                      ...(ownerScope && ownCall ? { toolCallId: ownCall.toolCallId } : {}),
                      ...(fleetCaller ? { fleetCaller } : {}),
                      ...(folders.runPass ? { runPass: folders.runPass } : {}),
                      ...(folders.cwd ? { cwd: folders.cwd } : {}),
                      ...(folders.roots ? { roots: folders.roots } : {}),
                      ...(folders.ownFilesOnly ? { ownFilesOnly: true } : {}),
                    },
                  },
                }
              : {}),
          };
          await assertBundledFlujoWorkloadEffectCurrent();
          keptFiles = await keepFilesOfCall({
            serverName, toolName, args: normalizedArgs, conversationId: trustedConversationId, callerNodeId, ownerScope,
            marks: async () => (offered ?? (await listServerTools(activeClient, serverName, 'all')).tools).find(tool => tool.name === toolName)?.annotations,
            signal,
          });
          return { kind: 'ready', params };
        },
      });
      if ('refused' in outcome) return outcome.refused;
      keptFiles?.answered(outcome.result);
      return {
        success: true,
        data: stampMcpAppOwnerScope(await readable(outcome.result), ownerScope),
      };
    }
    if (!client) {
      return {
        success: false,
        ...appGone(serverName),
        errorType: 'server-gone',
        statusCode: 404,
      };
    }
    // Refuse revoked or untracked local clients before discovery or accessing
    // the shared interpolation store. Recheck again at actual tool dispatch.
    await assertMcpIsolationDispatch(client, serverName);
    // MCP Apps may call tools only on their own backing server, and only when
    // the server's definition grants the "app" audience. The service passes
    // the exact client belonging to the frame's server; listing and dispatch
    // both happen on that same client object, so authorization cannot be
    // borrowed from another server connection.
    if (privateExecution) await verifyProtectedRecipient?.();
    if (source === "app" || source === "model") {
      const listed = await listServerTools(client, serverName, "all");
      if (listed.error) {
        if (wantsSignIn(client, new Error(listed.error))) return signInRefusal(serverName, toolName);
        return {
          success: false,
          error: `Could not verify MCP App access to tool '${toolName}' on '${serverName}': ${listed.error}`,
          errorType: "tool-authorization-list",
          statusCode: 502,
        };
      }

      offered = listed.tools;
      const access = checkToolCallVisibility(
        offered,
        serverName,
        toolName,
        source,
      );
      if (!access.allowed) {
        log.warn(`Rejected ${source} tool call: ${access.error}`);
        return {
          success: false,
          error: access.error,
          statusCode: access.statusCode,
        };
      }
    }

    // Resolve any global variable references in the arguments
    if (isolated || trustedHost) refuseGlobalVariables(client, args);
    if (!privateExecution && !isolated && !trustedHost) log.debug(`Original args for tool ${toolName}:`, args);
    // Private execution arguments and those of an App or another program do not read the shared interpolation/secret store.
    const resolvedArgs = privateExecution || isolated || trustedHost || !fillsGlobalVariables(source) ? args : await resolveGlobalVars(args, await goesToApp(serverName));

    // Ensure resolvedArgs is a record before normalizing
    const argsRecord =
      typeof resolvedArgs === "object" && resolvedArgs !== null
        ? (resolvedArgs as Record<string, unknown>)
        : {};

    // Preserve explicit null and omit undefined members without guessing defaults.
    const normalizedArgs = privateExecution ? normalizeExecutionToolArguments(executionExtensionContext!, toolName, argsRecord)
      : normalizeToolArguments(argsRecord);
    if (!privateExecution && !isolated && !trustedHost) log.debug(`Normalized args for tool ${toolName}:`, normalizedArgs);

    log.debug(`Calling tool ${toolName} with SDK timeout ${timeoutMs}ms`);
    const callOptions = {
      timeout: timeoutMs,
      resetTimeoutOnProgress: true,
      signal: combineAbortSignals(signal, serverGone.signal),
      onprogress: (progress: ToolCallProgress) => {
        life?.alive();
        ownCall?.restartLimit();
        if (!privateExecution) {
          if (!isolated && !trustedHost) log.debug(
            `Progress for tool ${toolName}: ${progress.progress}${progress.total !== undefined ? `/${progress.total}` : ""}${progress.message ? ` — ${progress.message}` : ""}`,
          );
          if (progress.message) output = withOutput(output, progress.message);
          onProgress?.(progress);
        }
      },
    };
    // MCP Tasks negotiation (issue #404). Task-augmented execution is
    // requested per request through `params.task` and ONLY when: the client
    // feature flag is on, the LIVE server advertised
    // `capabilities.tasks.requests.tools.call`, and the tool itself declares
    // `execution.taskSupport` (required/optional). Classic or incompatible
    // servers therefore never receive any Tasks metadata.
    const taskDecision = privateExecution
      ? { request: false, reason: 'private synchronous profile' } as Awaited<ReturnType<typeof decideTaskAugmentation>>
      : await decideTaskAugmentation(client, toolName);
    if (taskDecision.request) {
      log.info(
        `Requesting task-augmented execution of ${toolName} on ${serverName} (${taskDecision.reason})`,
      );
    }
    modernTaskCall = taskDecision.request && taskDecision.negotiation.generation === '2026-07-28';

    if (privateExecution) {
      const goOn = ownCall?.pauseLimit();
      giveBackPlace = await workerToolPlaces.take({ signal: combineAbortSignals(signal, executionExtensionSignal(executionExtensionContext!)) });
      goOn?.();
    }

    // The ONE v1/v2 signature difference FLUJO hits (see negotiatingClient.ts): v1 is
    // callTool(params, resultSchema?, options?), the v2 SDK dropped the
    // schema parameter — passing options in the v1 slot would silently discard
    // the timeout and progress forwarding.
    // This hook sees finalized business arguments. Authority never enters tool maps
    // or transcript payloads, and every actual dispatch receives fresh metadata.
    const privateMeta = privateExecution
      ? await executionToolRequestMeta(executionExtensionContext!, serverName, toolName, normalizedArgs) : undefined;
    const dispatchIdentity = taskDecision.request ? await resolveServerIdentity(serverName) : undefined;
    const fleetCaller = isolated || trustedHost ? undefined : linkedMachineMark();
    const requestParams = {
      name: toolName,
      arguments: normalizedArgs,
      ...(taskDecision.request && taskDecision.negotiation.generation !== '2026-07-28'
        ? buildTaskAugmentation(taskDecision.ttlMs) : {}),
      ...(privateMeta ? { _meta: privateMeta } : callerNodeId || ownerScope || folders.cwd || folders.roots || folders.runPass || fleetCaller
        ? {
            _meta: {
              flujo: {
                ...(callerNodeId ? { callerNodeId } : {}),
                ...(ownerScope ? { ownerScope } : {}),
                ...(ownerScope && ownCall ? { toolCallId: ownCall.toolCallId } : {}),
                // FLUJO's own tool server keeps a linked machine's work marked on the calls it makes back (#1894).
                ...(fleetCaller ? { fleetCaller } : {}),
                ...(folders.runPass ? { runPass: folders.runPass } : {}),
                // The calling chat's project folder: the shipped bash and
                // filesystem servers use it as their default/relative base.
                ...(folders.cwd && !isolated && !trustedHost ? { cwd: folders.cwd } : {}),
                // Under "Folder access: auto", the folders a project chat's
                // call is limited to; the servers only let them narrow.
                ...(folders.roots && !isolated && !trustedHost ? { roots: folders.roots } : {}),
                ...(folders.ownFilesOnly ? { ownFilesOnly: true } : {}),
              },
            },
          }
        : {}),
    };
    if (privateExecution) await verifyProtectedRecipient?.();
    await assertMcpIsolationDispatch(client, serverName);
    await assertBundledFlujoWorkloadEffectCurrent();
    const modernTasks = taskDecision.request && taskDecision.negotiation.generation === '2026-07-28'
      ? getTasksExtensionSession(client) : undefined;
    if (modernTaskCall && !modernTasks) throw new Error('Modern MCP Tasks session retired before submission');
    keptFiles = await keepFilesOfCall({
      serverName, toolName, args: normalizedArgs, conversationId: trustedConversationId, callerNodeId, ownerScope,
      marks: async () => (offered ?? (await listServerTools(client, serverName, 'all')).tools).find(tool => tool.name === toolName)?.annotations,
      signal,
    });
    life = watchServerLife(client, () => serverGone.abort());
    const response = modernTasks
      ? await modernTasks.callTool(JSON.parse(JSON.stringify(requestParams)), { ...extensionDispatchOptions(callOptions), expectedConversationId: trustedConversationId })
      : isNegotiatingClient(client)
      ? await (
          // eslint-disable-next-line flujo/no-double-cast -- negotiatingClient.ts types a v2 client as the SDK1 Client, whose callTool takes a result schema before the options.
          client.callTool as unknown as (
            params: typeof requestParams,
            options?: typeof callOptions,
          ) => ReturnType<Client["callTool"]>
        ).call(client, requestParams, callOptions)
      : await client.callTool(requestParams, undefined, callOptions);
    life.stop();
    keptFiles?.answered(response);

    if (privateExecution) {
      await assertExecutionExtensionCurrent(executionExtensionContext);
      return { success: true, data: validateExecutionToolResult(executionExtensionContext!, toolName, response) };
    }

    // -----------------------------------------------------------------------
    // MCP Tasks extension (io.modelcontextprotocol/tasks)
    // A task-augmented tools/call answers with `CreateTaskResult` ({ task })
    // instead of a CallToolResult. The full lifecycle (durable record, polling,
    // input_required, cancellation, terminal mapping) lives in clientTasks.ts;
    // classification is strict, so a normal tool payload that merely contains a
    // `task` key is never reinterpreted as a task handle.
    // -----------------------------------------------------------------------
    const classified = classifyToolCallResult(response, {
      taskRequested: taskDecision.request,
      generation: taskDecision.negotiation?.generation,
    });

    if (classified.kind === "protocol-invalid") {
      log.warn(
        `Server ${serverName} returned an invalid task result for ${toolName}: ${classified.reason}`,
      );
      return {
        success: false,
        error: `Server '${serverName}' returned an invalid MCP task result: ${classified.reason}`,
        errorType: "task-protocol-invalid",
        statusCode: 502,
        toolName,
      };
    }

    if (classified.kind === "task") {
      const serverIdentity = dispatchIdentity ?? await resolveServerIdentity(serverName);
      // A task on FLUJO's own registered connection, or one followed onto a new
      // connection, must stay on that server's current, unchanged connection. A
      // caller's own connection that FLUJO never registered cannot be replaced, so
      // its task is followed where it started, as before tasks were always recorded.
      const registered = liveClient(serverName) === client;
      const assertCurrent = async (current: Client) => {
        await assertMcpIsolationDispatch(current, serverName);
        await assertBundledFlujoWorkloadEffectCurrent();
        if ((registered || current !== client)
            && (serverIdentity === 'unknown' || liveClient(serverName) !== current || await resolveServerIdentity(serverName) !== serverIdentity)) {
          throw new Error('MCP task server connection identity changed');
        }
        if (originatingInputContext && getElicitationContext(serverName) !== originatingInputContext) throw new Error('MCP task originating run is no longer current');
      };
      // Only a durably recorded task with a known server identity may be
      // followed onto a replacement connection of that same server.
      const reacquireClient = serverIdentity !== 'unknown' ? async () => {
        const current = liveClient(serverName);
        return current && await resolveServerIdentity(serverName) === serverIdentity ? current : undefined;
      } : undefined;
      const taskResult = await runRemoteTaskLifecycle({
        client,
        ...(reacquireClient ? { reacquireClient } : {}),
        serverName,
        serverIdentity,
        toolName,
        args: normalizedArgs,
        task: classified.task,
        generation: taskDecision.negotiation?.generation,
        assertCurrent,
        timeoutMs,
        ...(signal ? { signal } : {}),
        ...(onProgress ? { onProgress } : {}),
        ownership: {
          ...(trustedConversationId ? { conversationId: trustedConversationId } : {}),
          ...(callerNodeId ? { nodeId: callerNodeId } : {}),
          ...(ownerScope ? { ownerScope } : {}),
          source,
        },
        ...(originatingInputContext ? { originatingInputContext } : {}),
        // With no negotiated capability information, cancellation stays
        // best-effort exactly as it was before this change.
        supportsCancel:
          taskDecision.negotiation.supportsCancel ||
          !taskDecision.negotiation.supported,
      });
      return taskResult.data === undefined ? taskResult : {
        ...taskResult,
        data: stampMcpAppOwnerScope(await readable(taskResult.data), ownerScope),
      };
    }

    return {
      success: true,
      data: stampMcpAppOwnerScope(await readable(response), ownerScope),
    };
  } catch (error) {
    life?.stop();
    if (error instanceof BundledFlujoWorkloadError) throw error;
    if (error instanceof GlobalVariableNotSentError || error instanceof SharedValueWaitsError) return approvalRefusal(error)!;
    if (error instanceof TrustedHostMcpError) return { success: false, error: error.code,
      errorType: 'mcp-host-consent', statusCode: 403 };
    if (error instanceof McpIsolationError) return { success: false, error: error.code,
      errorType: 'mcp-isolation', statusCode: error.code === 'ISOLATION_UNAVAILABLE' ? 503 : 403 };
    if (trustedHost) return { success: false, error: 'TRUSTED_HOST_TOOL_FAILED', errorType: 'mcp-host-consent', statusCode: 502 };
    if (isolated) return { success: false, error: 'ISOLATED_TOOL_FAILED', errorType: 'mcp-isolation', statusCode: 502 };
    if (executionExtensionContext || isProtectedExecutionServer(serverName)) {
      // SDK exceptions can contain request metadata. Never log or serialize them.
      return { success: false, error: error instanceof ExecutionExtensionError ? error.code : 'execution_tool_unavailable',
        statusCode: error instanceof ExecutionExtensionError ? error.status : 503, errorType: 'execution-call' };
    }
    if (modernTaskCall && !signal?.aborted && error instanceof Error && error.name === 'ZodError') return {
      success: false, error: `Server '${serverName}' returned an invalid modern MCP Tasks result.`,
      errorType: 'task-protocol-invalid', statusCode: 502, toolName,
    };
    log.warn(`Failed to call tool ${toolName} on server ${serverName}:`, error);
    let errorMessage = error instanceof Error ? error.message : "Unknown error";
    let statusCode = 500;

    // A caller-driven AbortSignal is an intentional cancellation, not a server
    // or transport failure. Preserve that distinction for MCP App hosts so they
    // can emit ui/notifications/tool-cancelled.
    if (signal?.aborted) {
      return {
        success: false,
        error: stoppedCallText(toolName, signal.reason, output),
        errorType: "cancelled",
        toolName,
      };
    }

    if (serverGone.signal.aborted) {
      log.warn(`Stopped waiting for tool ${toolName}: ${serverName} gave no sign of life`);
      return { success: false, error: serverGoneMessage(serverName), errorType: 'server-gone', toolName, statusCode: 504 };
    }
    if (error instanceof BrokenRemoteAppCallError) {
      return { success: false, error: lineBrokeMessage(serverName), errorType: 'server-gone', toolName, statusCode: 504 };
    }
    if (error instanceof RemoteAppCallTimedOutError) {
      return {
        success: false,
        error: toolTimeoutMessage(error.timeoutSeconds),
        errorType: 'timeout',
        toolName,
        timeout: error.timeoutSeconds,
        statusCode: 408,
      };
    }
    if (error instanceof FleetModelError) {
      return {
        success: false,
        error: `Failed to call tool: ${error.message}`,
        statusCode: error.status ?? (error.problem ? new FleetError(error.problem).status : 502),
      };
    }
    if (client && wantsSignIn(client, error)) return signInRefusal(serverName, toolName);
    if (brokeDuringRequest(error)) return { success: false, error: lineBrokeMessage(serverName), errorType: 'server-gone', toolName, statusCode: 504 };

    // SDK request timer fired (-32001). The SDK has already sent a
    // notifications/cancelled for the in-flight request as part of its timeout
    // handling, so the server has been told to stop; just map it to the
    // standardized timeout response shape.
    if (error instanceof TasksExtensionRequestTimeoutError ||
        isMcpRequestTimeout(error)) {
      const timeoutSeconds = Math.round(timeoutMs / 1000);
      log.warn(
        `Tool ${toolName} execution timed out after ${timeoutSeconds} seconds`,
      );
      return {
        success: false,
        error: toolTimeoutMessage(timeoutSeconds),
        errorType: "timeout",
        toolName,
        timeout: timeoutSeconds,
        statusCode: 408,
      };
    }

    // A server can report revocation between FLUJO's readiness preflight and
    // actual dispatch. Preserve the namespaced extension error instead of
    // guessing from a tool name or parsing provider-specific text.
    const stdioOAuthRevocation = client && serverSupportsExternalAuthorization(client)
      ? parseStdioOAuthRevocation(error)
      : undefined;
    if (stdioOAuthRevocation) {
      invalidateExternalAuthorizationStatus(serverName);
      try {
        // The namespaced error invalidates any readiness snapshot. Refresh it
        // immediately as required by the extension, while preserving the
        // original authorization-required result if status itself now fails.
        await getExternalAuthorizationStatus(client, serverName, {
          force: true,
        });
      } catch (statusError) {
        log.warn(
          `Failed to refresh mcp-stdio-oauth status after revocation on ${serverName}:`,
          statusError,
        );
      }
      return {
        success: false,
        error: stdioOAuthRevocation.message
          ? stdioOAuthRevocation.message
          : "External account authorization is required. Open the MCP page to authenticate.",
        errorType: "stdio-oauth-required",
        statusCode: 428,
        requiresAuthentication: true,
      };
    }

    // Check for OAuth-related errors
    if (
      errorMessage.includes("401") ||
      errorMessage.includes("Unauthorized") ||
      errorMessage.includes("invalid_token") ||
      errorMessage.includes("token_expired")
    ) {
      log.info(
        `OAuth authentication error detected for tool ${toolName} on server ${serverName}`,
      );
      return {
        success: false,
        error:
          "OAuth authentication failed or tokens have expired. Please re-authenticate the server.",
        statusCode: 401,
        requiresAuthentication: true,
      };
    }

    // Check for 404 errors which might indicate OAuth issues
    if (errorMessage.includes("404") || errorMessage.includes("Not Found")) {
      log.info(
        `404 error detected for tool ${toolName} on server ${serverName} - may indicate OAuth issues`,
      );
      statusCode = 404;
      errorMessage = `Tool endpoint not found (404). This may indicate OAuth authentication issues or the server may not be properly configured.`;
    }

    const protocolError = mcpProtocolError(error);
    if (protocolError) {
      errorMessage = `Failed to call tool: ${errorMessage} (Code: ${protocolError.code})`;
      statusCode = mcpErrorStatus(protocolError.code);
    } else {
      errorMessage = `Failed to call tool: ${errorMessage}`;
    }

    return {
      success: false,
      error: errorMessage,
      statusCode,
      ...(protocolError ? { protocolError } : {}),
    };
  } finally {
    giveBackPlace?.();
    await keptFiles?.end();
  }
}
