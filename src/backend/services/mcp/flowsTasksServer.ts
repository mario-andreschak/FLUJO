/** Modern Flows-as-tools serving. Legacy requests retain the original v1 route.
 * SDK admission/framing stays intact; Tasks use the pinned extension schemas.
 */
import {
  ProtocolError,
  ProtocolErrorCode,
  Server,
  specTypeSchemas,
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  type Result,
  type ServerContext,
} from '@modelcontextprotocol/server';
import {
  CallToolResultV2Schema, CreateTaskResultV2Schema, GetTaskRequestV2Schema,
  GetTaskResultV2Schema, UpdateTaskRequestV2Schema, UpdateTaskResultV2Schema,
  CancelTaskRequestV2Schema, CancelTaskResultV2Schema, hasTaskClientCapabilityV2,
} from '@modelcontextprotocol/ext-tasks/core/v2';
import { getCurrentWorkspace } from '@/utils/workspace';
import { isLocalRequest } from '@/utils/http/localRequest';
import { isOwnerPolicyConfigured, resolveOwnerRequest, type OwnerRequestAuthorization } from '@/backend/services/security/ownerAccess';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { executionExtensionAdapter, hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { getAuthorizedBundledFlujoWorkloadToolNames } from '@/backend/services/security/bundledFlujoWorkload';
import { flowToolsListTools, flowToolsCallTool, ownerScopeOf, runFlowTool } from './flowTools';
import { runWithPassOf } from './runPass';
import { isAuthoringTool } from './flowAuthoringTools';
import { authoringToolsForCaller, callAuthoringToolForCaller } from './authoringForCaller';
import { serverTaskStore, ServerTaskError, ServerTaskHandoff, setServerTaskContinuations } from './serverTasks';
import { flowToolContinuations } from './flowToolContinuations';
import { answerModernRequest, callsModernTool } from './modernAnswer';

// A task whose flow waits for a person follows the saved run, even after a restart (#1095).
setServerTaskContinuations(flowToolContinuations);

const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';
const OWNER_SCOPES = ['mcp:access', 'control:admin', 'secrets:read'] as const;

function ordinaryTaskProfile(): boolean {
  return !isWorkerMode() && !executionExtensionAdapter() && !hasExecutionExtensionContext()
    && getAuthorizedBundledFlujoWorkloadToolNames() === undefined;
}

async function admitted(auth: OwnerRequestAuthorization | undefined, workspace: string): Promise<void> {
  if (workspace !== getCurrentWorkspace() || await auth?.recheck()) {
    throw new ServerTaskError('TASK_ACCESS_DENIED');
  }
}

/**
 * With owner sign-in configured, every modern request needs the owner bearer.
 * Without it the route already admitted this local request exactly as it admits
 * a legacy one, so ordinary tools are served and Tasks, which belong to an
 * owner, are not offered. Where people sign in, the route admitted the person and the owner file does not count.
 */
async function resolveModernOwner(request: Request): Promise<{ auth?: OwnerRequestAuthorization; denied?: Response }> {
  if (currentAccountPrincipal()) return {};
  const resolved = await resolveOwnerRequest(request, OWNER_SCOPES, { requireBearer: true });
  if (resolved.ok) return { auth: resolved.authorization };
  return isOwnerPolicyConfigured() ? { denied: resolved.response } : {};
}

function taskCapability(ctx: ServerContext): boolean {
  // The SDK lifts reserved metadata out of handler params after validation.
  return hasTaskClientCapabilityV2({ _meta: ctx.mcpReq.envelope });
}

function formCapability(ctx: ServerContext): boolean {
  // SDK 2.3.1's generated RequestMetaEnvelope type is empty although the
  // documented runtime context retains the checked modern envelope fields.
  const capabilities = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)
    ?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const elicitation = capabilities?.elicitation;
  // The SDK's modern capability rules retain bare elicitation:{} as form
  // support; declaring an explicit URL-only mode removes that implication.
  return elicitation !== undefined && (elicitation.form !== undefined
    || (elicitation.form === undefined && elicitation.url === undefined));
}

function taskFailure(error: unknown): never {
  if (error instanceof ServerTaskError) {
    if (error.code === 'TASK_NOT_FOUND' || error.code === 'TASK_ACCESS_DENIED') {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Task is unavailable.');
    }
    if (error.code === 'TASK_INPUT_INVALID') {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid task input.');
    }
    throw new ProtocolError(ProtocolErrorCode.InternalError, 'Task operation is unavailable.');
  }
  throw error;
}

/** Strict owner admission precedes modern SDK parsing and every task effect. */
export async function handleModernFlowsMcpRequest(request: Request): Promise<Response> {
  if (!isLocalRequest(request.headers.get('host'), request.headers.get('origin'))) {
    return Response.json({ error: 'Forbidden.' }, { status: 403 });
  }
  const { auth, denied } = await resolveModernOwner(request);
  if (denied) return denied;
  const workspace = getCurrentWorkspace();
  const assertAuthorized = () => admitted(auth, workspace);
  const enabled = auth !== undefined && ordinaryTaskProfile();
  const assertTasks = async (ctx: ServerContext): Promise<OwnerRequestAuthorization> => {
    await assertAuthorized();
    if (!auth || !enabled || !ordinaryTaskProfile()
        || !taskCapability(ctx)) throw new ServerTaskError('TASK_ACCESS_DENIED');
    return auth;
  };

  return answerModernRequest(request, async () => {
    await assertAuthorized();
    const server = new Server({ name: 'flujo-flows', version: '3.46.3' }, {
      capabilities: { tools: {}, ...(enabled ? { extensions: { [TASKS_EXTENSION]: {} } } : {}) },
    });
    server.setRequestHandler('tools/list', async () => {
      await assertAuthorized();
      const authoring = authoringToolsForCaller();
      const listed = await flowToolsListTools();
      await assertAuthorized();
      const result = await specTypeSchemas.ListToolsResult['~standard'].validate({
        tools: [...authoring, ...listed.tools.filter(tool => !isAuthoringTool(tool.name))],
      });
      if (result.issues) throw new ProtocolError(ProtocolErrorCode.InternalError, 'Tool definitions are unavailable.');
      return result.value;
    });

    // tools/call goes through the fallback because a registered core handler
    // validates only synchronous results and cannot return extension task
    // types. Other requests get no fallback, so an unknown method keeps the
    // SDK's 404. The SDK rejects a routing header that disagrees with the body.
    if (callsModernTool(request)) server.fallbackRequestHandler = async (rpc, ctx): Promise<Result> => {
      if (rpc.method !== 'tools/call') throw new ProtocolError(ProtocolErrorCode.MethodNotFound, 'Method not found');
      await assertAuthorized();
      const parsed = await specTypeSchemas.CallToolRequestParams['~standard'].validate(rpc.params);
      if (parsed.issues) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid tool call.');
      const { name, arguments: args = {} } = parsed.value;
      await assertAuthorized();
      if (isAuthoringTool(name)) {
        const result = await callAuthoringToolForCaller(name, args);
        await assertAuthorized();
        return CallToolResultV2Schema.parse({ ...result, resultType: 'complete' });
      }

      // Resolve an actual authored tool before creating a durable task. Unknown
      // names keep the existing synchronous business error and create no work.
      const listed = await flowToolsListTools();
      await assertAuthorized();
      const knownFlow = listed.tools.some(tool => tool.name === name);
      if (enabled && knownFlow && taskCapability(ctx)) {
        try {
          const owner = await assertTasks(ctx);
          if (args.confirm === true && !formCapability(ctx)) return {
            resultType: 'complete', isError: true,
            content: [{ type: 'text', text: 'Confirmation requires negotiated form elicitation.' }],
          };
          const task = await serverTaskStore.create(owner, workspace, {
            run: async (execution) => {
              const assertTaskAuthorized = async () => {
                await execution.assertAuthorized();
                await assertTasks(ctx);
              };
              await assertTaskAuthorized();
              const { result, waitingIn } = await runWithPassOf(parsed.value._meta, () => runFlowTool(name, args, {
                abortSignal: execution.signal,
                assertAuthorized: assertTaskAuthorized,
                requestInput: async (requests) => {
                  await assertTaskAuthorized();
                  if (!formCapability(ctx) || Object.values(requests).some(entry =>
                    entry.method !== 'elicitation/create' || entry.params.mode !== 'form')) {
                    throw new ServerTaskError('TASK_INPUT_INVALID');
                  }
                  const responses = await execution.requestInput(requests);
                  await assertTaskAuthorized();
                  return responses;
                },
              }));
              await assertTaskAuthorized();
              // The run is saved and waits for a person: the task follows it from now on.
              if (waitingIn) return new ServerTaskHandoff(waitingIn);
              return CallToolResultV2Schema.parse({ ...result, resultType: 'complete' });
            },
          });
          await assertTasks(ctx);
          return CreateTaskResultV2Schema.parse(task);
        } catch (error) { return taskFailure(error); }
      }
      const result = await runWithPassOf(parsed.value._meta, () =>
        flowToolsCallTool(name, args, { abortSignal: request.signal, assertAuthorized, ownerScope: ownerScopeOf(parsed.value._meta) }));
      await assertAuthorized();
      return CallToolResultV2Schema.parse({ ...result, resultType: 'complete' });
    };

    if (enabled) {
      server.setRequestHandler('tasks/get', { params: GetTaskRequestV2Schema.shape.params }, async (params, ctx) => {
        try {
          const owner = await assertTasks(ctx);
          const task = await serverTaskStore.get(owner, workspace, params.taskId);
          await assertTasks(ctx);
          if (task.status === 'input_required' && task.inputRequests && !formCapability(ctx)) {
            throw new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability,
              'Form elicitation capability is required.', { requiredCapabilities: { elicitation: { form: {} } } });
          }
          return GetTaskResultV2Schema.parse(task);
        } catch (error) { return taskFailure(error); }
      });
      // The SDK lifts inputResponses into the validated request context for all
      // modern methods. Reconstruct the extension params from that public field.
      server.setRequestHandler('tasks/update', {
        params: UpdateTaskRequestV2Schema.shape.params.omit({ inputResponses: true }),
      }, async (params, ctx) => {
        try {
          const owner = await assertTasks(ctx);
          const input = UpdateTaskRequestV2Schema.shape.params.safeParse({
            ...params, inputResponses: ctx.mcpReq.inputResponses,
          });
          if (!input.success || ctx.mcpReq.droppedInputResponseKeys?.length) {
            throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid task input.');
          }
          const result = await serverTaskStore.update(owner, workspace, input.data.taskId, input.data.inputResponses);
          await assertTasks(ctx);
          return UpdateTaskResultV2Schema.parse(result);
        } catch (error) { return taskFailure(error); }
      });
      server.setRequestHandler('tasks/cancel', { params: CancelTaskRequestV2Schema.shape.params }, async (params, ctx) => {
        try {
          const owner = await assertTasks(ctx);
          const result = await serverTaskStore.cancel(owner, workspace, params.taskId);
          await assertTasks(ctx);
          return CancelTaskResultV2Schema.parse(result);
        } catch (error) { return taskFailure(error); }
      });
    }
    return server;
  }, {
    maxRequestBodySize: 256 * 1024,
    // Per-request SDK state is disposable. Durable jobs own separate signals.
    answer: async handler => {
      await assertAuthorized();
      const response = await handler.fetch(request);
      const revoked = await auth?.recheck();
      if (revoked) { await response.body?.cancel().catch(() => undefined); return revoked; }
      return response;
    },
  });
}
