/**
 * The general-purpose Agent shipped with a fresh FLUJO workspace.
 *
 * Keep this definition deliberately neutral: the user chooses the model and
 * supplies the conversation prompt. The Process node starts with a deliberate
 * allowlist from each of the four shipped MCP servers. The fleet tools are in
 * that list too; the FLUJO tool server itself leaves them out in worker mode
 * and for a bundled workload credential, and a tool the server does not offer
 * is never given to the model.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { answersNewChats, newChatAiOfAgent } from '@/shared/types/model/newChats';
import { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { flowService } from './index';

export { DEFAULT_FLUJO_AGENT_ID };
export const DEFAULT_FLUJO_AGENT_VERSION = 6;
export const DEFAULT_FLUJO_AGENT_SERVERS = [
  'bash',
  'browser',
  'filesystem',
  'flujo',
] as const;
export const DEFAULT_FLUJO_AGENT_TOOLS = {
  bash: [
    'run',
    'start',
    'status',
    'sleep',
    'wait',
    'kill',
    'list_sessions',
    'write_stdin',
    'shell_info',
  ],
  browser: [
    'browser_open',
    'browser_navigate',
    'browser_close',
    'browser_click',
    'browser_type',
    'browser_scroll',
    'browser_snapshot',
    'browser_screenshot',
  ],
  filesystem: [
    'read_file',
    'write_file',
    'edit_file',
    'list_dir',
    'file_browser_ui',
    'dir_tree',
    'search',
    'get_file_info',
    'create_directory',
    'move',
    'delete',
    'get_allowed_directories',
  ],
  flujo: [
    'list_models',
    'list_flows',
    'read_flow',
    'explain_flow',
    'update_flow',
    'execute_flow',
    'list_planned_executions',
    'list_conversations',
    'list_mcp_servers',
    'list_mcp_server_tools',
    'call_mcp_tool',
    'discover_capabilities',
    'find_mcp_server',
    'find_best_mcp_server',
    'fleet_machines',
    'fleet_ask',
    'fleet_start_team',
    'fleet_team',
    'fleet_copy',
    'fleet_remove',
    'fleet_power',
    'system_screenshot',
  ],
} as const satisfies Record<
  (typeof DEFAULT_FLUJO_AGENT_SERVERS)[number],
  readonly string[]
>;

function selectedServerTools(name: (typeof DEFAULT_FLUJO_AGENT_SERVERS)[number]): string[] {
  return [...DEFAULT_FLUJO_AGENT_TOOLS[name]];
}

/** Build the bundled definition without reading or writing storage. */
export function buildDefaultFlujoAgent(): Flow {
  const compiled = compileFlowSpec(
    {
      name: 'FLUJO',
      nodes: [
        { key: 'start', type: 'start', label: 'Start Node' },
        {
          key: 'process',
          type: 'process',
          label: 'Process Node',
          inputMode: 'full-history',
          servers: DEFAULT_FLUJO_AGENT_SERVERS.map((name) => ({
            name,
            tools: selectedServerTools(name),
          })),
        },
        { key: 'finish', type: 'finish' },
      ],
      edges: [
        { from: 'start', to: 'process' },
        { from: 'process', to: 'finish' },
      ],
    },
    {
      servers: DEFAULT_FLUJO_AGENT_SERVERS.map((name) => ({ name })),
    },
  );

  if (!compiled.flow) {
    throw new Error('Bundled FLUJO Agent could not be compiled');
  }

  compiled.flow.id = DEFAULT_FLUJO_AGENT_ID;
  compiled.flow.name = 'FLUJO';
  compiled.flow.favorite = true;
  const process = compiled.flow.nodes.find((node) => node.type === 'process');
  if (!process) throw new Error('Bundled FLUJO Agent is missing its Process node');
  process.data.properties = {
    ...(process.data.properties ?? {}),
    defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION,
  };
  return compiled.flow;
}

/** What an Agent does, without the step ids and the AI each FLUJO gave its own shipped Agent, and without the layout. */
function whatItDoes({ name, description, nodes, edges }: Flow): unknown {
  const place = new Map(nodes.map((node, index) => [node.id, index]));
  return {
    name,
    description: description ?? '',
    steps: nodes.map(({ type, data }) => ({ type, label: data.label, properties: { ...data.properties, boundModel: undefined } })),
    links: edges.map(({ source, target, data }) => ({ from: place.get(source), to: place.get(target), data })),
  };
}

/** Whether this is the shipped Agent and nobody edited it; the AI it uses does not count. */
export function isShippedAgentUnedited(flow: Flow): boolean {
  return flow.id === DEFAULT_FLUJO_AGENT_ID && isDeepStrictEqual(whatItDoes(flow), whatItDoes(buildDefaultFlujoAgent()));
}

/**
 * Upgrade the brief v1 definition, which shipped with four bound servers but
 * empty tool allowlists. Preserve node IDs, prompts, model selection, and every
 * other user-authored field; a non-empty tool selection is treated as an edit
 * and is never replaced.
 */
function upgradeToollessDefaultAgent(flow: Flow): Flow | null {
  const process = flow.nodes.find((node) => node.type === 'process');
  if (!process) return null;
  const version = Number(process.data.properties?.defaultAgentVersion ?? 0);
  if (version >= DEFAULT_FLUJO_AGENT_VERSION) return null;

  const mcpNodes = flow.nodes.filter((node) => node.type === 'mcp');
  const byServer = new Map(mcpNodes.map((node) => [
    String(node.data.properties?.boundServer ?? ''),
    node,
  ]));
  const oldBindings = DEFAULT_FLUJO_AGENT_SERVERS.map((name) => byServer.get(name));
  if (
    oldBindings.some((node) => !node)
    || oldBindings.some((node) => {
      const enabled = node?.data.properties?.enabledTools;
      return !Array.isArray(enabled) || enabled.length > 0;
    })
  ) {
    return null;
  }

  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      if (node.id === process.id) {
        return {
          ...node,
          data: {
            ...node.data,
            properties: {
              ...(node.data.properties ?? {}),
              defaultAgentVersion: DEFAULT_FLUJO_AGENT_VERSION,
            },
          },
        };
      }
      const server = String(node.data.properties?.boundServer ?? '') as
        (typeof DEFAULT_FLUJO_AGENT_SERVERS)[number];
      if (!DEFAULT_FLUJO_AGENT_SERVERS.includes(server)) return node;
      return {
        ...node,
        data: {
          ...node.data,
          properties: {
            ...(node.data.properties ?? {}),
            enabledTools: selectedServerTools(server),
          },
        },
      };
    }),
  };
}

/**
 * The shipped Agent has no AI until the user connects one, so "Start talking"
 * would fail. When the first AI is connected, the Agent adopts it, unless the
 * user already chose one or the AI cannot use tools. `mayReplace` says which
 * chosen one gives way. Returns whether it changed.
 */
export async function adoptFirstModelForDefaultAgent(
  model: Pick<Model, 'id' | 'supportsTools'>,
  mayReplace: (current: string) => boolean = () => false,
): Promise<boolean> {
  if (!model.id || model.supportsTools === false) return false;
  const flow = await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID);
  const processNodes = flow?.nodes.filter((node) => node.type === 'process') ?? [];
  if (!flow || processNodes.length !== 1) return false;
  const current = newChatAiOfAgent(flow);
  if (current && (current === model.id || !mayReplace(current))) return false;
  const saved = await flowService.saveFlow({
    ...flow,
    nodes: flow.nodes.map((node) => node.id === processNodes[0].id
      ? { ...node, data: { ...node.data, properties: { ...(node.data.properties ?? {}), boundModel: model.id } } }
      : node),
  });
  if (!saved.success) throw new Error(saved.error ?? 'The FLUJO Agent could not use the new AI');
  return true;
}

/** For whoever connected an AI before FLUJO came with an agent: it answers with the one new chats use. */
export async function adoptSavedModelForDefaultAgent(): Promise<void> {
  const { modelService } = await import('@/backend/services/model');
  const models = await modelService.loadModels();
  const model = answersNewChats(models);
  if (model) await adoptFirstModelForDefaultAgent(model, current => !models.some(({ id }) => id === current));
}

function withProcessVersion(flow: Flow, processId: string, version: number, changeNode: (node: Flow['nodes'][number]) => Flow['nodes'][number]): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((node) => node.id === processId
      ? { ...node, data: { ...node.data, properties: { ...(node.data.properties ?? {}), defaultAgentVersion: version } } }
      : changeNode(node)),
  };
}

function isExactly(enabled: unknown, shipped: readonly string[]): enabled is string[] {
  return Array.isArray(enabled) && enabled.length === shipped.length && shipped.every((tool) => enabled.includes(tool));
}

/** The bash tools version 2 shipped. `run` tells the model to call `shell_info`, which it lacked (#1701). */
const VERSION_2_BASH_TOOLS = DEFAULT_FLUJO_AGENT_TOOLS.bash.filter((tool) => tool !== 'shell_info');

const flujoToolsWithout = (...missing: string[]) => DEFAULT_FLUJO_AGENT_TOOLS.flujo.filter((tool) => !missing.includes(tool));

/** The FLUJO tools before the person's other FLUJO machines (#1890, #1894). */
const WITHOUT_FLEET = flujoToolsWithout('system_screenshot', ...DEFAULT_FLUJO_AGENT_TOOLS.flujo.filter((tool) => tool.startsWith('fleet_')));

/** The FLUJO tools each earlier version shipped. */
const EARLIER_FLUJO_TOOLS: Record<number, readonly string[]> = {
  2: WITHOUT_FLEET,
  3: WITHOUT_FLEET,
  4: flujoToolsWithout('system_screenshot', 'fleet_copy', 'fleet_remove'),
  5: flujoToolsWithout('system_screenshot'),
};

/**
 * Give version 2 the `shell_info` tool its `run` description names. Only an
 * Agent whose bash tools are still exactly the shipped version 2 list changes;
 * any edited selection is the user's and stays as it is.
 */
function addShellInfo(flow: Flow): Flow | null {
  const process = flow.nodes.find((node) => node.type === 'process');
  if (Number(process?.data.properties?.defaultAgentVersion ?? 0) !== 2) return null;
  const bash = flow.nodes.find((node) => node.type === 'mcp' && node.data.properties?.boundServer === 'bash');
  const enabled = bash?.data.properties?.enabledTools;
  if (!process || !bash || !isExactly(enabled, VERSION_2_BASH_TOOLS)) return null;
  return withProcessVersion(flow, process.id, 3, (node) => node.id === bash.id
    ? { ...node, data: { ...node.data, properties: { ...(node.data.properties ?? {}), enabledTools: [...enabled, 'shell_info'] } } }
    : node);
}

/**
 * Give an earlier version the FLUJO tools it lacks. Only an Agent whose FLUJO tools are
 * still exactly the shipped list changes; an edited selection stays the user's.
 */
function addFlujoTools(flow: Flow): Flow | null {
  const process = flow.nodes.find((node) => node.type === 'process');
  const shipped = EARLIER_FLUJO_TOOLS[Number(process?.data.properties?.defaultAgentVersion)];
  const flujo = flow.nodes.find((node) => node.type === 'mcp' && node.data.properties?.boundServer === 'flujo');
  const enabled = flujo?.data.properties?.enabledTools;
  if (!process || !shipped || !flujo || !isExactly(enabled, shipped)) return null;
  return withProcessVersion(flow, process.id, DEFAULT_FLUJO_AGENT_VERSION, (node) => node.id === flujo.id
    ? { ...node, data: { ...node.data, properties: { ...(node.data.properties ?? {}), enabledTools: [...DEFAULT_FLUJO_AGENT_TOOLS.flujo] } } }
    : node);
}

/** The bundled-version repairs, in order; each one takes the Agent one version further when it applies. */
function upgradeDefaultAgent(flow: Flow): Flow | null {
  const toolless = upgradeToollessDefaultAgent(flow);
  if (toolless) return toolless;
  let current = flow;
  let changed = false;
  for (const step of [addShellInfo, addFlujoTools]) {
    const next = step(current);
    if (next) {
      current = next;
      changed = true;
    }
  }
  return changed ? current : null;
}

async function makeDefaultFlujoAgent(): Promise<Flow> {
  const bundled = buildDefaultFlujoAgent();
  const saved = await flowService.saveFlow(bundled);
  if (!saved.success) {
    throw new Error(saved.error ?? 'Failed to seed the default FLUJO Agent');
  }
  return bundled;
}

/** Whoever deleted the shipped Agent gets it back as it was, or a new one when the trash let go of it. */
export async function bringBackDefaultFlujoAgent(): Promise<void> {
  if (await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID)) return;
  const [{ listTrash }, { restoreDeletedEntity }] = await Promise.all([
    import('@/backend/services/trash'), import('@/backend/services/trash/entityRestore'),
  ]);
  const deleted = (await listTrash({ kind: 'flow' })).find(({ itemId }) => itemId === DEFAULT_FLUJO_AGENT_ID);
  if (!deleted || !await restoreDeletedEntity(deleted.id)) await makeDefaultFlujoAgent();
  await adoptSavedModelForDefaultAgent();
}

/**
 * Seed the shipped Agent when missing, unless the person deleted it, and apply narrow bundled-version repairs.
 * Returns `null` when it stays deleted.
 */
export async function ensureDefaultFlujoAgent(): Promise<Flow | null> {
  const existing = await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID);
  if (existing) {
    const upgraded = upgradeDefaultAgent(existing);
    if (!upgraded) return existing;
    const saved = await flowService.saveFlow(upgraded);
    if (!saved.success) {
      throw new Error(saved.error ?? 'Failed to enable the default FLUJO Agent tools');
    }
    return upgraded;
  }

  return await loadItem(StorageKey.BUILT_IN_AGENT_DELETED, false) ? null : makeDefaultFlujoAgent();
}
