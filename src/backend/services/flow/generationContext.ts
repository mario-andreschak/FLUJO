/**
 * Building-block context for flow authoring (issue #14 + FlowSpec-as-public-API).
 *
 * Everything a FlowSpec may reference — configured models, MCP servers and their
 * tools, existing flows as subflow targets — gathered once and offered in three
 * forms:
 *   - `blocks`: structured JSON, for the MCP `list_flow_building_blocks` tool
 *   - `catalog`: human/model-readable text, folded into the generator prompt
 *   - `compile` + `validatorServers`: the shapes compileFlowSpec / validateFlow take
 *
 * Guardrails: connected servers only are asked for tools (never spawn a server to
 * introspect it — same rule as buildHandoffDescription). Every model, tool and flow is
 * listed; their descriptions share a part of the AI's context window and the longest
 * are shortened when they do not all fit.
 */
import { createLogger } from '@/utils/logger';
import { Flow } from '@/shared/types/flow';
import { TOOL_RESULT_BYTES_PER_TOKEN, toolResultContextWindow } from '@/shared/toolResultLimit';
import { shortenToFit } from '@/shared/utils/shortenToFit';
import { flowsMeantBy } from '@/shared/types/flow/apiName';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { flowService } from '@/backend/services/flow';
import { CompileContext, CompileIssue } from '@/utils/shared/flowSpecCompiler';
import { FlowValidationIssue, FlowValidationResult } from '@/utils/shared/flowValidation';

const log = createLogger('backend/services/flow/generationContext');

/** All descriptions together may take this part of the AI's context window. */
const DESCRIPTIONS_WINDOW_DIVISOR = 20;
/** What a list of flows shows of each description; get_flow has it whole. */
export const MAX_FLOW_DESCRIPTION_CHARS = 300;

export interface BuildingBlockModel {
  id: string;
  name: string;
  displayName?: string;
  /** Its name for programs, when another model has the same name. */
  apiName?: string;
  description?: string;
}

export interface BuildingBlockServer {
  name: string;
  connected: boolean;
  /** Present only when connected (tool names + descriptions). */
  tools?: Array<{ name: string; description?: string }>;
}

export interface BuildingBlockFlow {
  id: string;
  name: string;
  /** Its name for programs, when another flow has the same name. */
  apiName?: string;
  description?: string;
  nodeCount: number;
}

/** The structured "what can a FlowSpec reference" answer. */
export interface BuildingBlocks {
  models: BuildingBlockModel[];
  servers: BuildingBlockServer[];
  flows: BuildingBlockFlow[];
}

export interface GenerationContext {
  blocks: BuildingBlocks;
  /** Reference-resolution context for compileFlowSpec. */
  compile: CompileContext;
  /** Text catalog for the generator's system prompt. */
  catalog: string;
  /** Server status list in the shape validateFlow expects; missing when it could not be read. */
  validatorServers?: Array<{ name: string; status?: string }>;
}

const oneLine = (text: string): string => String(text).replace(/\s+/g, ' ').trim();

export function truncate(text: string, max: number): string {
  const clean = oneLine(text);
  return clean.length <= max ? clean : `${clean.slice(0, max).trimEnd()}…`;
}

/**
 * Enumerate what flow authoring may wire up. Never spawns a server: only servers
 * already connected are asked for their tools; offline ones are listed by name.
 */
export async function gatherGenerationContext(contextWindow?: number): Promise<GenerationContext> {
  const models = await modelService.loadModels();
  const blockModels: BuildingBlockModel[] = models.map((m) => ({
    id: m.id,
    name: m.name,
    ...(m.displayName ? { displayName: m.displayName } : {}),
    ...(m.apiName ? { apiName: m.apiName } : {}),
    ...(m.description ? { description: oneLine(m.description) } : {}),
  }));

  const blockServers: BuildingBlockServer[] = [];
  const serverTools: Record<string, string[]> = {};
  /** Unknown until the saved apps could be read. */
  let servers: Array<{ name: string; status: string }> | undefined;
  try {
    const configs = await mcpService.loadServerConfigs();
    if (Array.isArray(configs)) {
      servers = [];
      for (const config of configs) {
        if (config.disabled) {
          servers.push({ name: config.name, status: 'disabled' });
          continue;
        }
        let connected = false;
        try {
          const status = await mcpService.getServerStatus(config.name);
          connected = status?.status === 'connected';
        } catch (error) {
          log.debug(`getServerStatus failed for ${config.name}; listing name only`, error);
        }
        servers.push({ name: config.name, status: connected ? 'connected' : 'disconnected' });
        if (!connected) {
          blockServers.push({ name: config.name, connected: false });
          continue;
        }
        const { tools, error } = await mcpService.listServerTools(config.name);
        if (error) {
          blockServers.push({ name: config.name, connected: false });
          continue;
        }
        const toolList = (tools ?? [])
          .filter((t) => t.name)
          .map((t) => ({
            name: t.name,
            ...(t.description ? { description: oneLine(t.description) } : {}),
          }));
        serverTools[config.name] = toolList.map((t) => t.name);
        blockServers.push({ name: config.name, connected: true, tools: toolList });
      }
    }
  } catch (error) {
    log.warn('Could not load MCP servers for the authoring context', error);
  }

  let flows: Flow[] = [];
  try {
    flows = await flowService.loadFlows();
  } catch (error) {
    log.warn('Could not load flows for the authoring context', error);
  }
  const blockFlows: BuildingBlockFlow[] = agentsToChoose(flows).map((f) => ({
    id: f.id,
    name: f.name,
    ...(f.apiName ? { apiName: f.apiName } : {}),
    ...(f.description ? { description: oneLine(f.description) } : {}),
    nodeCount: f.nodes?.length ?? 0,
  }));

  const blocks: BuildingBlocks = { models: blockModels, servers: blockServers, flows: blockFlows };
  shortenDescriptions(blocks, contextWindow);
  return {
    blocks,
    compile: {
      models: models.map((m) => ({ id: m.id, name: m.name, displayName: m.displayName, ...(m.apiName ? { apiName: m.apiName } : {}) })),
      ...(servers ? { servers: servers.map(({ name }) => ({ name })) } : {}),
      serverTools,
      flows: flows.map((f) => ({ id: f.id, name: f.name, ...(f.apiName ? { apiName: f.apiName } : {}) })),
    },
    catalog: renderCatalog(blocks),
    validatorServers: servers,
  };
}

function shortenDescriptions(blocks: BuildingBlocks, contextWindow?: number): void {
  const described = [...blocks.models, ...blocks.servers.flatMap((server) => server.tools ?? []), ...blocks.flows]
    .filter((entry) => entry.description);
  const room = toolResultContextWindow(contextWindow).tokens * TOOL_RESULT_BYTES_PER_TOKEN / DESCRIPTIONS_WINDOW_DIVISOR;
  const texts = shortenToFit(described.map((entry) => entry.description!), room);
  described.forEach((entry, index) => { entry.description = texts[index]; });
}

/** Render the text catalog the generator's system prompt embeds. */
export function renderCatalog(blocks: BuildingBlocks): string {
  const lines: string[] = [];

  lines.push('AVAILABLE MODELS (reference by id or name):');
  if (blocks.models.length === 0) lines.push('  (none configured)');
  for (const m of blocks.models) {
    const label = m.displayName && m.displayName !== m.name ? `"${m.displayName}" (${m.name})` : m.name;
    const desc = m.description ? ` — ${m.description}` : '';
    lines.push(`  - id: ${m.id} — ${label}${desc}`);
  }

  lines.push('', 'AVAILABLE MCP SERVERS (attach to process nodes via "servers"):');
  if (blocks.servers.length === 0) lines.push('  (none configured)');
  for (const server of blocks.servers) {
    if (!server.connected) {
      lines.push(`  - ${server.name} (offline — tools unknown; may still be used)`);
      continue;
    }
    lines.push(`  - ${server.name}:`);
    for (const tool of server.tools ?? []) {
      const desc = tool.description ? ` — ${tool.description}` : '';
      lines.push(`      - ${tool.name}${desc}`);
    }
  }

  lines.push('', 'EXISTING FLOWS (usable as subflow targets via "flow"):');
  if (blocks.flows.length === 0) lines.push('  (none)');
  for (const flow of blocks.flows) {
    const which = flowsMeantBy(flow.name, blocks.flows).length > 1
      ? ` (id: ${flow.id}${flow.apiName ? `, for programs "${flow.apiName}"` : ''})` : '';
    const desc = flow.description ? ` — ${flow.description}` : ` — ${flow.nodeCount} nodes`;
    lines.push(`  - "${flow.name}"${which}${desc}`);
  }

  return lines.join('\n');
}

/** Fold compile issues into the validator's result shape (single list for callers). */
export function mergeIssues(
  compileIssues: CompileIssue[],
  validation: FlowValidationResult
): FlowValidationResult {
  const compiled: FlowValidationIssue[] = compileIssues.map((i) => ({
    severity: i.severity,
    code: i.code,
    message: i.message,
  }));
  const issues = [...compiled, ...validation.issues];
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  return {
    issues,
    errorCount,
    warningCount: issues.length - errorCount,
    isRunnable: errorCount === 0,
  };
}
