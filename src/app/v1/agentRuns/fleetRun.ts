import { createHash } from 'node:crypto';
import type { Flow } from '@/shared/types/flow';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import {
  FLEET_STEP_RESULT_CHARS,
  shortenedResultNote,
  type FleetAgentMark,
  type FleetAgentStatus,
  type FleetAgentStep,
  type FleetToolsOff,
} from '@/shared/fleetModels';

/**
 * How this machine answers a linked machine that uses one of its models or agents as a Fleet model (#1954):
 * `agent` runs it as this machine's agent, with this machine's tools, in a conversation kept here; `plain` is a
 * direct model call without them (`toolsOff` says why).
 */
export type FleetAgentRun =
  | { kind: 'agent'; flowDefinition?: Flow }
  | { kind: 'plain'; toolsOff?: FleetToolsOff };

/**
 * `flujo_approval`: the calls a Fleet run here waits on a person's approval for, sent once right before
 * `flujo_status: 'awaiting_tool_approval'`, so the machine that asked can show them and send the answer.
 */
export interface FleetAgentApproval {
  calls: Array<{ id: string; name: string; arguments: string; server?: string; tool?: string }>;
}

/** The `flujo_approval` calls of the run's waiting approvals, with the tool server each runs on when FLUJO knows it. */
export function fleetApprovalCalls(
  pending: ReadonlyArray<{ id: string; function: { name: string; arguments: string } }>,
  toolNameMap: Readonly<Record<string, { server?: string; tool?: string }>> | undefined,
): FleetAgentApproval['calls'] {
  return pending.map(call => {
    const destination = toolNameMap?.[call.function.name];
    return {
      id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
      ...(destination?.server ? { server: destination.server } : {}),
      ...(destination?.tool ? { tool: destination.tool } : {}),
    };
  });
}

/** `flujo_fleet_agent`, the mark that tells the asking machine this one understood the request. */
export function fleetAgentMark(run: FleetAgentRun, conversationId?: string): { flujo_fleet_agent: FleetAgentMark } {
  return {
    flujo_fleet_agent: run.kind === 'agent'
      ? { ...(conversationId ? { conversationId } : {}) }
      : { ...(run.toolsOff ? { toolsOff: run.toolsOff } : {}) },
  };
}

function textOf(content: FlujoChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : '')).join('\n');
}

function shortened(text: string): { content: string; dropped?: number } {
  const dropped = text.length - FLEET_STEP_RESULT_CHARS;
  if (dropped <= 0) return { content: text };
  return { content: `${text.slice(0, FLEET_STEP_RESULT_CHARS)}${shortenedResultNote(dropped)}`, dropped };
}

const stepIdOf = (conversationId: string, toolCallId: string): string =>
  `mcp_${createHash('sha256').update(JSON.stringify([conversationId, toolCallId])).digest('hex').slice(0, 32)}`;

/**
 * The tool step a message of this machine's agent shows to the machine that asked, or null for an answer. A call of
 * one of the asking machine's own tools (`isCallersTool`) is no step of this machine: it reaches that machine as a
 * call to run, and shows there as its own step.
 */
export function fleetAgentStep(
  message: FlujoChatMessage, isCallersTool: (name: string) => boolean = () => false, conversationId?: string,
): FleetAgentStep | null {
  if (message.role === 'assistant') {
    const calls = requireFunctionToolCalls(message.tool_calls).filter(call => !isCallersTool(call.function.name));
    if (!calls.length) return null;
    return {
      type: 'tool_call',
      calls: calls.map(call => {
        const destination = message.mcpToolCalls?.[call.id];
        return {
          id: call.id,
          ...(conversationId ? { stepId: stepIdOf(conversationId, call.id) } : {}),
          name: call.function.name,
          arguments: call.function.arguments,
          ...(destination ? { server: destination.serverName, tool: destination.toolName } : {}),
        };
      }),
    };
  }
  if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
    return { type: 'tool_result', toolCallId: message.tool_call_id, ...(message.toolFailed ? { failed: true } : {}), ...shortened(textOf(message.content)) };
  }
  return null;
}

/** `flujo_status` on the last chunk: how the run here ended. A run someone stopped ended, but not with an error. */
export function fleetAgentStatus(
  finish: 'completed' | 'error' | 'stop',
  state: { status?: string; isCancelled?: boolean } | undefined,
): FleetAgentStatus {
  const stateStatus = state?.status;
  if (finish === 'error') return state?.isCancelled ? 'stopped' : 'error';
  if (finish === 'completed') return 'completed';
  if (stateStatus === 'awaiting_tool_approval') return 'awaiting_tool_approval';
  return stateStatus === 'paused_debug' ? 'paused' : 'stopped';
}
