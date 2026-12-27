import type { NextRequest } from 'next/server';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { json } from '@/app/api/mcp/_helpers';
import { assertBundledFlujoWorkloadAction, BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import type { FlujoTool } from '@/shared/flujoTools';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

const log = createLogger('backend/services/mcp/flujoControlApi');

export const FLUJO_AUTHORING_TOOLS = [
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
] as const satisfies readonly FlujoTool[];

export const FLUJO_FLOW_TOOLS = [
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
] as const satisfies readonly FlujoTool[];

export const FLUJO_SERVER_TOOLS = [
  'list_mcp_servers',
  'list_mcp_server_tools',
  'call_mcp_tool',
  'restart_mcp_server',
  'set_mcp_server_enabled',
  'system_screenshot',
] as const satisfies readonly FlujoTool[];

export const FLUJO_AUTOMATION_TOOLS = [
  'list_models',
  'list_planned_executions',
  'run_planned_execution',
  'update_planned_execution',
  'create_planned_execution',
  'delete_planned_execution',
  'clear_waiting_starts',
  'create_ticket_for_human',
] as const satisfies readonly FlujoTool[];

export const FLUJO_STATE_TOOLS = [
  'list_conversations',
  'read_conversation',
  'kv_get',
  'kv_set',
] as const satisfies readonly FlujoTool[];

type FlujoToolName =
  | (typeof FLUJO_AUTHORING_TOOLS)[number]
  | (typeof FLUJO_FLOW_TOOLS)[number]
  | (typeof FLUJO_SERVER_TOOLS)[number]
  | (typeof FLUJO_AUTOMATION_TOOLS)[number]
  | (typeof FLUJO_STATE_TOOLS)[number];

type ToolRequestBody = {
  name?: unknown;
  args?: unknown;
  /** The run the call belongs to (`_meta.flujo.ownerScope`). */
  run?: unknown;
};

/**
 * Domain-scoped HTTP adapter used by the standalone mcp-flujo process.
 *
 * Each route passes a closed allowlist. This intentionally is not an arbitrary
 * internal-service or MCP dispatcher endpoint: adding a tool requires assigning
 * it to a named domain route and reviewing that route's boundary.
 */
export async function handleFlujoToolRequest(
  request: NextRequest,
  allowedTools: readonly FlujoToolName[],
): Promise<Response> {
  const lock = await assertUnlocked();
  if (lock) return lock;

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: ToolRequestBody = jsonBody.value as ToolRequestBody;

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || !(allowedTools as readonly string[]).includes(name)) {
    return json({ error: 'Unknown or unavailable tool for this control endpoint.' }, 404);
  }
  if (body.args !== undefined && (!body.args || typeof body.args !== 'object' || Array.isArray(body.args))) {
    return json({ error: '"args" must be an object.' }, 400);
  }

  try {
    // Dynamic imports preserve MCPService's initialization boundary and keep all
    // validation, redaction, recursion/cadence limits, and orchestration in the
    // existing authoritative implementation.
    const [{ mcpService }, { internalCallTool }] = await Promise.all([
      import('@/backend/services/mcp'),
      import('@/backend/services/mcp/internalTools'),
    ]);
    await assertBundledFlujoWorkloadAction(typeof body.name === 'string' ? body.name : '', request.method, request.nextUrl.pathname, body.args ?? {});
    const result: CallToolResult = await internalCallTool(
      mcpService,
      name,
      (body.args ?? {}) as Record<string, unknown>,
      'host',
      typeof body.run === 'string' ? body.run : undefined,
      request.signal,
      assertLocalRequest(request, { strictLoopback: true }) === null,
    );
    await assertBundledFlujoWorkloadAction(typeof body.name === 'string' ? body.name : '', request.method, request.nextUrl.pathname, body.args ?? {});
    return json(result, 200);
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) return error.response;
    log.error('FLUJO control tool failed', {
      name,
      error: error instanceof Error ? error.message : String(error),
    });
    return json({ error: 'The FLUJO control operation failed.' }, 500);
  }
}
