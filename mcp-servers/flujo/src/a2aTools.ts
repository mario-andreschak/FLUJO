import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { fleetRequest } from './fleetTools.js';

export const A2A_TOOL_NAMES = ['a2a_agents', 'a2a_invoke'] as const;
export type A2AToolName = (typeof A2A_TOOL_NAMES)[number];

export function isA2ATool(name: string): name is A2AToolName {
  return (A2A_TOOL_NAMES as readonly string[]).includes(name);
}

interface ListedA2APeer {
  id: string;
  name: string;
  url: string;
  endpointUrl: string;
  localModelId?: string;
  card: {
    name: string;
    description: string;
    version: string;
    skills: Array<{ id: string; name: string; description: string }>;
  };
}

export function a2aToolDefinitions(): Tool[] {
  return [
    {
      name: 'a2a_agents',
      description:
        'List A2A (Agent-to-Agent protocol) agents connected to this FLUJO workspace, or register a new external A2A agent by its URL (discovers /.well-known/agent-card.json and exposes it in Talk, Flows and Meetings).',
      inputSchema: {
        type: 'object',
        properties: {
          registerUrl: {
            type: 'string',
            description: 'Optional HTTP(S) base or Agent Card URL to discover and register before listing.',
          },
          name: {
            type: 'string',
            description: 'Optional friendly display name when registering a new A2A agent.',
          },
        },
        additionalProperties: false,
      },
      annotations: { openWorldHint: true },
    },
    {
      name: 'a2a_invoke',
      description:
        'Invoke an external A2A (Agent-to-Agent protocol) agent by its registered peer id/name (from a2a_agents) or by URL, and wait for its answer. Pass contextId back on follow-up calls to continue the same multi-turn A2A conversation.',
      inputSchema: {
        type: 'object',
        properties: {
          peer: {
            type: 'string',
            description: 'Registered A2A peer id or name (from a2a_agents), or an HTTP(S) URL to discover and invoke.',
          },
          message: {
            type: 'string',
            description: 'Message text to send to the A2A agent.',
          },
          skillId: {
            type: 'string',
            description: 'Optional skill id advertised on the A2A Agent Card.',
          },
          contextId: {
            type: 'string',
            description: 'Optional A2A contextId from a previous a2a_invoke call to continue the conversation.',
          },
          timeoutSeconds: {
            type: 'number',
            description: 'Maximum wait in seconds (5 to 3600, default 300).',
          },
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

export async function callA2ATool(name: A2AToolName, args: Record<string, unknown>): Promise<CallToolResult> {
  try {
    if (name === 'a2a_agents') {
      if (typeof args.registerUrl === 'string' && args.registerUrl.trim()) {
        await fleetRequest<{ peer: ListedA2APeer }>('/api/a2a/peers', {
          method: 'POST',
          body: {
            url: args.registerUrl.trim(),
            ...(typeof args.name === 'string' && args.name.trim() ? { name: args.name.trim() } : {}),
          },
          timeoutMs: 30_000,
        });
      }
      const listed = await fleetRequest<{ peers: ListedA2APeer[] }>('/api/a2a/peers', { timeoutMs: 15_000 });
      return asResult({
        agents: listed.peers.map((p) => ({
          id: p.id,
          name: p.name,
          endpointUrl: p.endpointUrl,
          localModelId: p.localModelId,
          description: p.card.description,
          skills: p.card.skills,
        })),
      });
    }

    const peerQuery = typeof args.peer === 'string' ? args.peer.trim() : '';
    const message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!peerQuery || !message) {
      return asResult('Both "peer" and "message" are required.', true);
    }

    let peerId = peerQuery;
    if (/^https?:\/\//i.test(peerQuery)) {
      const registered = await fleetRequest<{ peer: ListedA2APeer }>('/api/a2a/peers', {
        method: 'POST',
        body: { url: peerQuery },
        timeoutMs: 30_000,
      });
      peerId = registered.peer.id;
    } else {
      const listed = await fleetRequest<{ peers: ListedA2APeer[] }>('/api/a2a/peers', { timeoutMs: 15_000 });
      const matched =
        listed.peers.find((p) => p.id === peerQuery)
        ?? listed.peers.find((p) => p.name.toLowerCase() === peerQuery.toLowerCase());
      if (!matched) {
        return asResult(`No registered A2A agent matches "${peerQuery}". Call a2a_agents first.`, true);
      }
      peerId = matched.id;
    }

    const timeoutSeconds =
      typeof args.timeoutSeconds === 'number' && Number.isFinite(args.timeoutSeconds)
        ? Math.min(3600, Math.max(5, Math.round(args.timeoutSeconds)))
        : 300;
    const invoked = await fleetRequest<{
      answer: string;
      contextId: string;
      taskId?: string;
      state: string;
      peerName?: string;
    }>(`/api/a2a/peers/${encodeURIComponent(peerId)}/invoke`, {
      method: 'POST',
      body: {
        message,
        ...(typeof args.skillId === 'string' && args.skillId.trim() ? { skillId: args.skillId.trim() } : {}),
        ...(typeof args.contextId === 'string' && args.contextId.trim() ? { contextId: args.contextId.trim() } : {}),
        timeoutSeconds,
      },
      timeoutMs: (timeoutSeconds + 30) * 1000,
    });
    return asResult(invoked);
  } catch (error) {
    return asResult(error instanceof Error ? error.message : String(error), true);
  }
}
