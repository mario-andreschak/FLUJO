import { createHash, randomUUID } from 'node:crypto';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { mcpEdge } from '@/utils/shared/flowSpecCompiler';
import { hasAllTools, mayUseTool } from '@/shared/utils/enabledTools';

type Apps = ChatSetup['apps'];

/** What a chat gives an agent on top of its own. */
export interface Additions {
  instructions?: string;
  apps?: Apps;
}

const ADDED_APP = 'chat-app-';

const promptOf = (node: FlowNode): string =>
  typeof node.data.properties?.promptTemplate === 'string' ? node.data.properties.promptTemplate : '';

function withPrompt(node: FlowNode, promptTemplate: string): FlowNode {
  const { promptTemplate: _before, ...properties } = node.data.properties ?? {};
  return { ...node, data: { ...node.data, properties: { ...properties, ...(promptTemplate ? { promptTemplate } : {}) } } };
}

/** Every step reads what Start says, except the ones that leave it out. */
const holdsInstructions = (node: FlowNode): boolean =>
  node.type === 'start' || (node.type === 'process' && Boolean(node.data.properties?.excludeStartNodePrompt));

function appsOfStep(agent: Flow, step: FlowNode, server: string): FlowNode[] {
  const attached = new Set(agent.edges.flatMap(({ source, target }) => source === step.id ? [target] : target === step.id ? [source] : []));
  return agent.nodes.filter(node => attached.has(node.id) && node.data.properties?.boundServer === server);
}

/** The agent with the additions of a chat. `tools` are the names of the tools somebody picked of each added app; without names, it comes with all it has. */
export function withAdditions(agent: Flow, { instructions, apps = [] }: Additions, tools: Readonly<Record<string, string[] | undefined>>): Flow {
  const nodes = instructions
    ? agent.nodes.map(node => holdsInstructions(node) ? withPrompt(node, [promptOf(node), instructions].filter(Boolean).join('\n\n')) : node)
    : [...agent.nodes];
  const edges = [...agent.edges];
  for (const step of agent.nodes.filter(node => node.type === 'process')) {
    apps.forEach(({ server }, index) => {
      const own = appsOfStep(agent, step, server);
      const added = tools[server]?.filter(tool => !own.some(node => mayUseTool(node.data.properties?.enabledTools, tool)));
      const hasIt = added ? added.length === 0 : own.some(node => hasAllTools(node.data.properties?.enabledTools));
      if (hasIt || !(server in tools)) return;
      const app: FlowNode = {
        id: `${ADDED_APP}${step.id}-${index}`,
        type: 'mcp',
        position: { x: step.position.x + 320, y: step.position.y + 150 * index },
        data: { label: server, type: 'mcp', properties: { boundServer: server, ...(added && { enabledTools: added }) } },
      };
      nodes.push(app);
      edges.push(mcpEdge(step, app));
    });
  }
  return { ...agent, nodes, edges };
}

/** The agent as it was before the chat gave it something on top. */
export function withoutAdditions(copy: Flow, { instructions }: Additions = {}): Flow {
  const withoutText = (node: FlowNode) => {
    const prompt = promptOf(node);
    if (!instructions || !holdsInstructions(node) || !prompt.endsWith(instructions)) return node;
    return withPrompt(node, prompt.slice(0, -instructions.length).replace(/\n\n$/, ''));
  };
  const isAdded = (id: string) => id.startsWith(ADDED_APP);
  return {
    ...copy,
    nodes: copy.nodes.filter(node => !isAdded(node.id)).map(withoutText),
    edges: copy.edges.filter(({ source, target }) => !isAdded(source) && !isAdded(target)),
  };
}

/** The agent with what the chat gave it on top as its own, for good. */
export function withOwnAdditions(copy: Flow): Flow {
  const own = new Map(copy.nodes.filter(({ id }) => id.startsWith(ADDED_APP)).map(node => [node.id, { ...node, id: randomUUID() }]));
  return {
    ...copy,
    nodes: copy.nodes.map(node => own.get(node.id) ?? node),
    edges: copy.edges.map(edge => {
      const app = own.get(edge.target);
      return app ? mcpEdge(copy.nodes.find(({ id }) => id === edge.source)!, app) : edge;
    }),
  };
}

const markOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** The same for two agents that work the same way, wherever their steps stand on the canvas. */
export function agentVersionOf({ nodes, edges, allowedModels, behaviorRules }: Flow): string {
  return markOf([
    nodes.map(({ id, type, data }) => {
      const { promptTemplate, ...properties } = data.properties ?? {};
      return [id, type, data.label, properties, promptTemplate || null];
    }),
    edges.map(({ source, sourceHandle, target, targetHandle, data }) => [source, sourceHandle, target, targetHandle, data]),
    allowedModels ?? null,
    behaviorRules ?? [],
  ]);
}

export const instructionsOfAgent = (agent: Flow) => agent.nodes.map(promptOf);

export function markOfInstructions(instructions: Array<string | undefined>): string | undefined {
  const said = instructions.filter(Boolean);
  return said.length > 0 ? markOf(said) : undefined;
}

/** The apps and tools the steps of an agent have. */
export function appsOfAgent(agent: Flow): Apps {
  const apps = new Map<string, Apps[number]>();
  for (const node of agent.nodes) {
    const server = node.data.properties?.boundServer;
    if (node.type !== 'mcp' || typeof server !== 'string' || !server) continue;
    const own = node.data.properties?.enabledTools as string[] | undefined;
    const { tools } = apps.get(server) ?? { tools: [] };
    apps.set(server, { server, ...(own && tools ? { tools: [...new Set([...tools, ...own])] } : {}) });
  }
  return [...apps.values()];
}
