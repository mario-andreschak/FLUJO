import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { fleetRequest } from './fleetTools.js';

export const A2A_TOOL_NAMES = ['a2a_agents', 'a2a_invoke'] as const;
export type A2AToolName = (typeof A2A_TOOL_NAMES)[number];

export function isA2ATool(name: string): name is A2AToolName {
  return (A2A_TOOL_NAMES as readonly string[]).includes(name);
}

interface ConnectedAgent {
  id: string;
  name: string;
  url: string;
  endpointUrl: string;
  card: { description: string; skills: Array<{ id: string; name: string; description: string }> };
}

export function a2aToolDefinitions(): Tool[] {
  return [
    {
      name: 'a2a_agents',
      description:
        'Lists the outside agents connected to this FLUJO: agents that run in other programs and speak the A2A protocol. '
        + 'With "registerUrl" it connects one first, which then also shows up as an AI in chats, flows and meetings; do that only when the user asks for it.',
      inputSchema: {
        type: 'object',
        properties: {
          registerUrl: { type: 'string', description: 'The web address of an outside agent to connect before listing.' },
          name: { type: 'string', description: 'The name the connected agent gets here. Left out, it keeps its own.' },
        },
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'a2a_invoke',
      description:
        'Asks a connected outside agent (see a2a_agents) and waits until it is done, however long it works. '
        + 'Send "contextId" from the answer again to go on in the same conversation.',
      inputSchema: {
        type: 'object',
        properties: {
          peer: { type: 'string', description: 'The id, the name or the web address of the connected agent.' },
          message: { type: 'string', description: 'What to ask or tell the agent.' },
          skillId: { type: 'string', description: 'The id of one of the skills the agent offers.' },
          contextId: { type: 'string', description: 'The contextId of an earlier answer, to go on in that conversation.' },
        },
        required: ['peer', 'message'],
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
  ];
}

function asResult(value: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

async function connectedAgents(signal?: AbortSignal): Promise<ConnectedAgent[]> {
  return (await fleetRequest<{ peers: ConnectedAgent[] }>('/api/a2a/peers', { signal })).peers;
}

/** `signal` ends when the call is stopped; FLUJO then stops the outside agent too. */
export async function callA2ATool(name: A2AToolName, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  try {
    if (name === 'a2a_agents') {
      const url = textOf(args.registerUrl);
      const newName = textOf(args.name);
      if (url) {
        await fleetRequest('/api/a2a/peers', {
          method: 'POST', body: { url, ...(newName ? { name: newName } : {}) }, timeoutMs: null, signal,
        });
      }
      return asResult({
        agents: (await connectedAgents(signal)).map(({ id, name: agentName, endpointUrl, card }) => ({
          id, name: agentName, endpointUrl, description: card.description, skills: card.skills,
        })),
      });
    }

    const wanted = textOf(args.peer);
    const message = textOf(args.message);
    if (!wanted || !message) return asResult('Send "peer", the agent to ask, and "message", what to ask it.', true);
    const agents = await connectedAgents(signal);
    const agent = agents.find(({ id }) => id === wanted)
      ?? agents.find((candidate) => candidate.name.toLowerCase() === wanted.toLowerCase())
      ?? agents.find(({ url, endpointUrl }) => url === wanted || endpointUrl === wanted);
    if (!agent) {
      return asResult(`No connected agent is called "${wanted}". a2a_agents lists them, and connects a new one when the user wants that.`, true);
    }
    const skillId = textOf(args.skillId);
    const contextId = textOf(args.contextId);
    return asResult(await fleetRequest(`/api/a2a/peers/${encodeURIComponent(agent.id)}/invoke`, {
      method: 'POST',
      body: { message, ...(skillId ? { skillId } : {}), ...(contextId ? { contextId } : {}) },
      timeoutMs: null,
      signal,
    }));
  } catch (error) {
    return asResult(error instanceof Error ? error.message : String(error), true);
  }
}
