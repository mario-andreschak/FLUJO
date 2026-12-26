import { createHash } from 'node:crypto';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { decodeToolName, type ToolNameMap } from '@/backend/execution/flow/handlers/toolNamespace';
import { isShippedBrowser } from '@/backend/services/agentPermissions';
import { fleetAddressKind } from '@/backend/services/fleet/addressKinds';
import { canonicalJson } from '@/backend/services/fleet/encoding';
import { isBuiltInFlujoServer } from '@/backend/services/fleet/fleetCaller';
import { mcpService } from '@/backend/services/mcp';
import { serverConfigInUse } from '@/backend/services/mcp/retiringServers';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import { isProjectAwareServer } from '@/backend/services/projects/projectStore';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import type { ToolAction } from './needsApproval';

const log = createLogger('backend/services/approvals/toolAction');

/** A call as an AI makes it. */
export interface MadeCall {
  /** The name FLUJO offered the tool under. */
  name: string;
  args: Record<string, unknown>;
}

export interface KnownAction {
  action: ToolAction;
  /** Called through FLUJO's own app: it does not start in the chat's folder then. */
  isForwarded?: true;
  /** It is a program on this computer, so it can change files here. */
  runsHere?: true;
  /** What an app of somebody else says its tool is, and how FLUJO starts the app. `undefined` when it does not answer. */
  definitionNow?: () => Promise<string | undefined>;
}

async function configOf(app: string): Promise<MCPServerConfig | undefined> {
  const configs = await mcpService.loadServerConfigs();
  return Array.isArray(configs) ? serverConfigInUse(configs, app) : undefined;
}

function kindOf(config: MCPServerConfig | undefined): ToolAction['kind'] {
  if (config?.transport === 'stdio' && isProjectAwareServer(config)) return shippedDescriptorForConfig(config)?.packageDirectory === 'bash' ? 'shell' : 'files';
  if (isShippedBrowser(config)) return 'browser';
  return isBuiltInFlujoServer(config) ? 'flujo' : 'app';
}

const addressOf = (config: MCPServerConfig): string => 'websocketUrl' in config ? config.websocketUrl : 'serverUrl' in config ? config.serverUrl : '';

/** FLUJO starts it, or it was started here and FLUJO reaches it by an address of this computer. */
const runsHere = (config: MCPServerConfig): boolean => config.transport === 'stdio' || fleetAddressKind(addressOf(config)) === 'loopback';

/** How FLUJO names the tools of apps. One it does not know any more is no tool of its own. */
const NAME_OF_AN_APP_TOOL = /^mcp_|_-_-_/;

const offeredNow = async (app: string, tool: string) =>
  (await mcpService.listServerTools(app, 'model')).tools.find(({ name }) => name === tool);

async function definitionOf(app: string, tool: string, config: MCPServerConfig | undefined): Promise<string | undefined> {
  const offered = await offeredNow(app, tool).catch(() => undefined);
  if (!offered || !config) return undefined;
  const { name, description, inputSchema, annotations } = offered;
  const { transport, isolation, source } = config;
  const starts = 'command' in config
    ? { command: config.command, args: config.args, cwd: config.cwd, env: Object.keys(config.env ?? {}) }
    : { url: addressOf(config) };
  return createHash('sha256').update(canonicalJson({ name, description, inputSchema, annotations, transport, isolation, source, starts })).digest('base64url');
}

/** What a tool of an app is about to do. Without its marks the app is asked for them. */
export async function actionOfApp(
  app: string, tool: string, args: Record<string, unknown>, marks?: ToolAnnotations,
): Promise<KnownAction> {
  const annotations = marks ?? (await offeredNow(app, tool).catch(() => undefined))?.annotations;
  const config = await configOf(app);
  const kind = kindOf(config);
  if (kind === 'flujo' && tool === 'call_mcp_tool' && typeof args.server === 'string' && typeof args.tool === 'string') {
    const [server, inner] = [args.server.trim(), args.tool.trim()];
    const made = args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args as Record<string, unknown> : {};
    return { ...await actionOfApp(server, inner, made), isForwarded: true };
  }
  return {
    action: {
      kind, app, tool, args,
      ...(annotations?.readOnlyHint === true ? { readOnly: true } : {}),
      ...(annotations?.destructiveHint === true ? { destructive: true } : {}),
    },
    ...(config && runsHere(config) ? { runsHere: true as const } : {}),
    ...(kind === 'app' ? { definitionNow: () => definitionOf(app, tool, config) } : {}),
  };
}

/** The arguments the tool will really get. A fixed one that cannot be looked up now stays unknown. */
async function argumentsOf({ name, args }: MadeCall, { presetArgs, context }: Pick<ToolNameMap[string], 'presetArgs' | 'context'>): Promise<Record<string, unknown>> {
  try {
    return await applyPresetArguments(args, presetArgs, context);
  } catch (error) {
    log.warn(`A fixed argument of ${name} cannot be looked up yet`, error);
    return { ...args, ...Object.fromEntries(Object.keys(presetArgs ?? {}).map((key) => [key, null])) };
  }
}

/** What a call is about to do, whichever AI makes it. */
export async function actionOf(call: MadeCall, tools: ToolNameMap | undefined): Promise<KnownAction> {
  const known = decodeToolName(call.name, tools);
  if (!known) return { action: { kind: NAME_OF_AN_APP_TOOL.test(call.name) ? 'app' : 'own', tool: call.name, args: call.args } };
  return actionOfApp(known.server, known.tool, await argumentsOf(call, known), known.annotations);
}
