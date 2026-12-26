import type { FleetAgentStep } from '@/shared/fleetModels';
import { newResponseId, type McpApprovalRequestOutputItem, type McpCallOutputItem, type ResponseOutputItem } from './wire';

/**
 * The tool steps a Fleet run takes on the machine that runs it (#1954), as Responses items: each tool that machine
 * runs with its own tool servers is an `mcp_call` item, each step that waits for a person's approval an
 * `mcp_approval_request` item. The machine that asked shows them as that machine's steps.
 */

/** One approval a Fleet run waits for, as the engine announces it. */
export interface FleetApprovalCall {
  id: string;
  name: string;
  arguments: string;
  server?: string;
  tool?: string;
}

/** A step of an earlier response of the same turn that had no result yet, so its result can still be matched. */
export interface OpenFleetStep {
  toolCallId: string;
  item: McpCallOutputItem;
}

export interface FleetStepEvents {
  emit(event: string, data: Record<string, unknown>): void;
  /** Adds an item to the response's output and says where. */
  add(item: ResponseOutputItem): number;
  replace(outputIndex: number, item: ResponseOutputItem): void;
}

/** The approval request id the machine that asked answers with `mcp_approval_response`. */
export function approvalRequestId(toolCallId: string): string {
  return `mcpr_${toolCallId}`;
}

/** The tool call an `mcp_approval_response` answers, or null when the id is not one FLUJO gave out. */
export function toolCallOfApprovalRequest(id: unknown): string | null {
  return typeof id === 'string' && id.startsWith('mcpr_') && id.length > 5 ? id.slice(5) : null;
}

export class FleetStepItems {
  private readonly open = new Map<string, { item: McpCallOutputItem; outputIndex: number | undefined }>();

  constructor(private readonly events: FleetStepEvents, earlier: readonly OpenFleetStep[] = []) {
    for (const step of earlier) this.open.set(step.toolCallId, { item: step.item, outputIndex: undefined });
  }

  accept(step: FleetAgentStep): void {
    if (step.type === 'tool_call') {
      for (const call of Array.isArray(step.calls) ? step.calls : []) {
        if (!call?.id || this.open.has(call.id)) continue;
        const item: McpCallOutputItem = {
          type: 'mcp_call', id: call.stepId ?? newResponseId('mcp'), server_label: call.server ?? '', name: call.tool ?? call.name,
          arguments: call.arguments ?? '', status: 'in_progress',
        };
        this.show(call.id, item);
      }
      return;
    }
    const known = this.open.get(step.toolCallId);
    if (!known) return;
    const outputIndex = known.outputIndex ?? this.show(step.toolCallId, known.item);
    this.open.delete(step.toolCallId);
    const done: McpCallOutputItem = {
      ...known.item, output: step.content ?? '', approval_request_id: null,
      ...(step.dropped ? { flujo_dropped: step.dropped } : {}),
      ...(step.failed
        ? { error: { type: 'mcp_tool_execution_error', content: step.content ?? '' }, status: 'failed' }
        : { status: 'completed' }),
    };
    this.events.replace(outputIndex, done);
    this.events.emit(step.failed ? 'response.mcp_call.failed' : 'response.mcp_call.completed', { item_id: done.id, output_index: outputIndex });
    this.events.emit('response.output_item.done', { output_index: outputIndex, item: done });
  }

  /** Each tool step that waits for an approval there becomes an `mcp_approval_request` item. */
  askApproval(calls: readonly FleetApprovalCall[]): void {
    for (const call of calls) {
      if (!call?.id) continue;
      const requestId = approvalRequestId(call.id);
      const step = this.open.get(call.id);
      if (step?.outputIndex !== undefined) {
        step.item = { ...step.item, approval_request_id: requestId };
        this.events.replace(step.outputIndex, step.item);
      }
      const item: McpApprovalRequestOutputItem = {
        type: 'mcp_approval_request', id: requestId, server_label: call.server ?? step?.item.server_label ?? '',
        name: call.tool ?? step?.item.name ?? call.name, arguments: call.arguments ?? step?.item.arguments ?? '',
      };
      const outputIndex = this.events.add(item);
      this.events.emit('response.output_item.added', { output_index: outputIndex, item });
      this.events.emit('response.output_item.done', { output_index: outputIndex, item });
    }
  }

  /** Steps still without a result when the response ends: they end incomplete here and stay open for the next one. */
  closeOpen(): OpenFleetStep[] {
    const left: OpenFleetStep[] = [];
    for (const [toolCallId, step] of this.open) {
      left.push({ toolCallId, item: step.item });
      if (step.outputIndex === undefined) continue;
      const done: McpCallOutputItem = { ...step.item, status: 'incomplete' };
      this.events.replace(step.outputIndex, done);
      this.events.emit('response.output_item.done', { output_index: step.outputIndex, item: done });
    }
    this.open.clear();
    return left;
  }

  private show(toolCallId: string, item: McpCallOutputItem): number {
    const outputIndex = this.events.add(item);
    this.open.set(toolCallId, { item, outputIndex });
    this.events.emit('response.output_item.added', { output_index: outputIndex, item: { ...item, arguments: '' } });
    this.events.emit('response.mcp_call_arguments.done', { item_id: item.id, output_index: outputIndex, arguments: item.arguments });
    this.events.emit('response.mcp_call.in_progress', { item_id: item.id, output_index: outputIndex });
    return outputIndex;
  }
}
