import { AsyncLocalStorage } from 'node:async_hooks';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  McpGetSkillResultSchema,
  McpListSkillsResultSchema,
} from './skills.js';
import { patientFetch } from './patientFetch.js';

// This is a distinct child-process capability, never an owner credential.
const workloadCredential = (() => {
  const token = process.env.FLUJO_MCP_WORKLOAD_TOKEN;
  const audience = process.env.FLUJO_MCP_WORKLOAD_AUDIENCE;
  if (token === undefined && audience === undefined) return undefined;
  if (process.env.FLUJO_WORKER_MODE === '1' || !token || !/^flo_mcp1_[A-Za-z0-9_-]{43}$/.test(token)
      || !audience) throw new Error('Invalid bundled FLUJO workload credentials.');
  const url = new URL(audience);
  if (!['http:', 'https:'].includes(url.protocol)
      || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.origin !== audience || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('The bundled FLUJO workload audience must be an exact loopback origin.');
  }
  const workspace = process.env.FLUJO_WORKSPACE;
  if (!workspace || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(workspace)) {
    throw new Error('Invalid bundled FLUJO workload workspace.');
  }
  return Object.freeze({ token, audience, workspace });
})();

/**
 * Work a linked machine started in FLUJO (#1894) reaches this server with `_meta.flujo.fleetCaller`. Every call this
 * server makes back to FLUJO for it names that machine, so a tool it dispatches (call_mcp_tool, execute_flow) stays
 * that machine's work and cannot use this FLUJO's fleet. A mark ending in `+person` limits nothing; FLUJO notes the
 * changes that work makes as that machine's (#1926).
 */
export const FLEET_CALLER_HEADER = 'x-flujo-fleet-caller';
/**
 * When people sign in to FLUJO, each request it sends here carries `_meta.flujo.runSign`: the calls this server makes
 * back for it act for the person or automation the request works for. FLUJO takes the sign back with the answer.
 */
export const RUN_SIGN_HEADER = 'x-flujo-run-sign';
/** The header that tells FLUJO that a call belongs to the automation that works alone there. */
export const PASS_HEADER = 'x-flujo-run-pass';
/** The linked machine a request works for, the call in FLUJO that sent it, the sign of whoever it works for, and the pass of the automation that works alone. */
const askers = new AsyncLocalStorage<{ fleetCaller?: string; call: { run?: string; toolCallId?: string }; runSign?: string; runPass?: string }>();

function flujoMeta(meta: unknown): Record<string, unknown> {
  const flujo = meta && typeof meta === 'object' ? (meta as { flujo?: unknown }).flujo : undefined;
  return flujo && typeof flujo === 'object' ? flujo as Record<string, unknown> : {};
}

export function fleetCallerOf(meta: unknown): string | undefined {
  const caller = flujoMeta(meta).fleetCaller;
  return typeof caller === 'string' && /^m_[A-Za-z0-9]{26}(?:\+person)?$/.test(caller) ? caller : undefined;
}

/** Runs one request of this server as the work `_meta` names. */
export function withAsker<T>(meta: unknown, work: () => T): T {
  const { ownerScope, toolCallId, runSign, runPass } = flujoMeta(meta);
  return askers.run({
    fleetCaller: fleetCallerOf(meta),
    call: {
      ...(typeof ownerScope === 'string' ? { run: ownerScope } : {}),
      ...(typeof toolCallId === 'string' ? { toolCallId } : {}),
    },
    ...(typeof runSign === 'string' ? { runSign } : {}),
    ...(typeof runPass === 'string' ? { runPass } : {}),
  }, work);
}

/** The run in FLUJO this request belongs to, and its call, so FLUJO can ask the person in its chat and bring a later result there. */
export function askingCall(): { run?: string; toolCallId?: string } {
  return askers.getStore()?.call ?? {};
}

export function askerHeaders(): Record<string, string> {
  const { fleetCaller, runSign, runPass } = askers.getStore() ?? {};
  return {
    ...(fleetCaller ? { [FLEET_CALLER_HEADER]: fleetCaller } : {}),
    ...(runSign ? { [RUN_SIGN_HEADER]: runSign } : {}),
    ...(runPass ? { [PASS_HEADER]: runPass } : {}),
  };
}

export type FlujoOperation =
  | 'listTools'
  | 'callTool'
  | 'listResources'
  | 'listResourceTemplates'
  | 'readResource'
  | 'listSkills'
  | 'getSkill';

type FlujoPayload = {
  name?: string;
  args?: Record<string, unknown>;
  uri?: string;
  cursor?: string;
  skillUri?: string;
};

const AUTHORING_TOOLS = new Set([
  'list_flow_building_blocks',
  'get_flow_authoring_guide',
  'validate_flow_spec',
  'draft_flow',
  'draft_generated_flow',
  'create_flow',
  'suggest_tools_for_flow_step',
  'apply_tools_to_flow_step',
  'check_flow_plausibility',
  'find_mcp_server',
  'find_best_mcp_server',
  'install_mcp_server',
  'install_best_mcp_server',
  'read_persona_composition',
  'update_persona_composition',
]);
const FLOW_TOOLS = new Set([
  'propose_ui_action',
  'list_flows',
  'discover_capabilities',
  'execute_flow',
  'explain_flow',
  'read_flow',
  'update_flow',
  'list_flow_versions',
  'read_flow_version',
  'revert_flow',
  'list_harness_targets',
  'configure_harness',
  'read_harness_history',
  'activate_harness_version',
  'delete_flow',
]);
const SERVER_TOOLS = new Set([
  'list_mcp_servers',
  'list_mcp_server_tools',
  'call_mcp_tool',
  'restart_mcp_server',
  'set_mcp_server_enabled',
  'system_screenshot',
]);
const AUTOMATION_TOOLS = new Set([
  'list_models',
  'list_planned_executions',
  'run_planned_execution',
  'update_planned_execution',
  'create_planned_execution',
  'delete_planned_execution',
  'clear_waiting_starts',
  'create_ticket_for_human',
]);
const STATE_TOOLS = new Set([
  'list_conversations',
  'read_conversation',
  'kv_get',
  'kv_set',
]);

export function flujoBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.FLUJO_BASE_URL?.trim();
  const base = configured || 'http://127.0.0.1:4200';
  let end = base.length;
  while (end > 0 && base.charCodeAt(end - 1) === 47) end -= 1;
  const result = base.slice(0, end);
  if (env.FLUJO_WORKER_MODE === '1') {
    const url = new URL(result);
    if (!['http:', 'https:'].includes(url.protocol)
        || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        || url.username || url.password) {
      throw new Error('The worker FLUJO MCP client requires a loopback FLUJO_BASE_URL.');
    }
  }
  return result;
}

/**
 * Fleet tools call FLUJO's `/api/fleet/*` routes. A bundled workload credential only opens the reviewed
 * `/api/mcp/flujo/*` actions, and a worker FLUJO is not part of a fleet, so neither offers them.
 */
export function fleetToolsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !workloadCredential && env.FLUJO_WORKER_MODE !== '1';
}

export function flujoWorkspace(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.FLUJO_WORKSPACE?.trim();
  return configured && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(configured)
    ? configured
    : 'default-workspace';
}

export function toolRoute(name: string): string {
  if (AUTHORING_TOOLS.has(name)) return '/api/mcp/flujo/authoring';
  if (FLOW_TOOLS.has(name)) return '/api/mcp/flujo/flows';
  if (SERVER_TOOLS.has(name)) return '/api/mcp/flujo/servers';
  if (AUTOMATION_TOOLS.has(name)) return '/api/mcp/flujo/automation';
  if (STATE_TOOLS.has(name)) return '/api/mcp/flujo/state';
  throw new Error(`Unknown FLUJO tool: ${name}`);
}

class FlujoHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'FlujoHttpError';
  }
}

async function requestJson<T>(
  path: string,
  init: { method?: string; body?: string } = {},
  /** Ends the wait for work that takes as long as it needs. Everything else has to answer soon. */
  untilDone?: { signal?: AbortSignal },
): Promise<T> {
  const controller = new AbortController();
  // Fresh package and private-authority fences run throughout authenticated requests.
  const timeoutMs = workloadCredential ? 120_000 : 30_000;
  const timeout = untilDone ? undefined : setTimeout(() => controller.abort(), timeoutMs);
  timeout?.unref?.();
  try {
    const baseUrl = flujoBaseUrl();
    if (workloadCredential) {
      if (baseUrl !== workloadCredential.audience || process.env.FLUJO_WORKER_MODE === '1'
          || process.env.FLUJO_WORKSPACE !== workloadCredential.workspace) {
        throw new Error('Bundled FLUJO workload destination or workspace changed.');
      }
    } else if (process.env.FLUJO_MCP_WORKLOAD_TOKEN !== undefined || process.env.FLUJO_MCP_WORKLOAD_AUDIENCE !== undefined) {
      throw new Error('Bundled FLUJO workload credentials must be configured before client initialization.');
    }
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-flujo-workspace': flujoWorkspace(),
      ...(process.env.FLUJO_WORKER_MODE === '1' && process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN
        ? { authorization: `Bearer ${process.env.FLUJO_SNAPSHOT_CONTROL_TOKEN}` } : {}),
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...askerHeaders(),
    };
    if (workloadCredential) {
      headers.authorization = `Bearer ${workloadCredential.token}`;
      headers['x-flujo-workspace'] = workloadCredential.workspace;
    }
    const url = `${baseUrl}${path}`;
    const response = untilDone
      ? await patientFetch(url, { method: init.method ?? 'GET', body: init.body, headers, signal: untilDone.signal ?? controller.signal })
      : await fetch(url, {
        ...init,
        cache: 'no-store',
        signal: controller.signal,
        ...(workloadCredential ? { redirect: 'error' as const } : {}),
        headers,
      } as RequestInit);
    const text = await response.text();
    let body: unknown = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`FLUJO returned a non-JSON response (${response.status}).`);
      }
    }
    if (!response.ok) {
      const message =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `FLUJO request failed (${response.status}).`;
      throw new FlujoHttpError(response.status, message);
    }
    return body as T;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`FLUJO request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

/** Typed HTTP transport for the stateless standalone mcp-flujo process. */
export async function flujoRequest<T>(
  operation: FlujoOperation,
  payload: FlujoPayload = {},
  signal?: AbortSignal,
): Promise<T> {
  if (operation === 'listTools') {
    return requestJson<T>('/api/mcp/flujo/tools');
  }
  if (operation === 'listResources' || operation === 'listResourceTemplates') {
    const result = await requestJson<{
      resources: unknown[];
      resourceTemplates: unknown[];
      error?: string;
      nextCursor?: string;
    }>(`/api/mcp/flujo/resources${payload.cursor ? `?cursor=${encodeURIComponent(payload.cursor)}` : ''}`);
    if (operation === 'listResources') {
      return {
        resources: result.resources,
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
        ...(result.error ? { error: result.error } : {}),
      } as T;
    }
    return {
      resourceTemplates: result.resourceTemplates,
      ...(result.error ? { error: result.error } : {}),
    } as T;
  }
  if (operation === 'readResource') {
    return requestJson<T>('/api/mcp/flujo/resources/read', {
      method: 'POST',
      body: JSON.stringify({ uri: payload.uri }),
    });
  }
  if (operation === 'listSkills') {
    const result = await requestJson<unknown>(`/api/mcp/flujo/skills${payload.cursor ? `?cursor=${encodeURIComponent(payload.cursor)}` : ''}`);
    return McpListSkillsResultSchema.parse(result) as T;
  }
  if (operation === 'getSkill') {
    const uri = payload.skillUri?.trim();
    if (!uri) throw new McpError(ErrorCode.InvalidParams, 'A standalone MCP Skill URI is required.');
    try {
      const result = await requestJson<unknown>('/api/mcp/flujo/skills', {
        method: 'POST',
        body: JSON.stringify({ uri }),
      });
      return McpGetSkillResultSchema.parse(result) as T;
    } catch (error) {
      if (error instanceof FlujoHttpError && (error.status === 400 || error.status === 404)) {
        throw new McpError(ErrorCode.InvalidParams, error.message);
      }
      throw error;
    }
  }

  const name = payload.name?.trim() ?? '';
  if (!name) throw new Error('A FLUJO tool name is required.');
  return requestJson<T>(toolRoute(name), {
    method: 'POST',
    body: JSON.stringify({ name, args: payload.args ?? {}, run: askingCall().run }),
  }, { signal });
}
