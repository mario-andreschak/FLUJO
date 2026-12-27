import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { MCP_EVENT_DELIVERY_MODES, mcpEventSource, type FileWatchEvent, type PlannedExecution, type ScheduleTriggerConfig } from '@/shared/types/plannedExecution';
import { validateSchedule } from './triggers/schedule';

const FILE_EVENTS: readonly FileWatchEvent[] = ['add', 'change', 'unlink'];

export const isEveryWeeks = (value: unknown): value is NonNullable<ScheduleTriggerConfig['everyWeeks']> => {
  const { count, from } = Object(value) as { count?: unknown; from?: unknown };
  return Number.isInteger(count) && Number(count) > 0 && typeof from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(from) && !Number.isNaN(Date.parse(from));
};

/** What is missing or wrong in the start of an automation, or null when it can start with it. */
export function whatIsWrongWithStart(trigger: PlannedExecution['trigger'] | undefined): string | null {
  if (!trigger || typeof trigger !== 'object') {
    return 'A trigger is required';
  }
  switch (trigger.type) {
    case 'schedule': {
      const result = validateSchedule(trigger.cron, trigger.timezone);
      if (!result.valid) return `Invalid schedule: ${result.error}`;
      return trigger.everyWeeks === undefined || isEveryWeeks(trigger.everyWeeks) ? null
        : 'everyWeeks needs a whole number of weeks as "count" and the day it counts from as "from", such as "2027-01-04"';
    }
    case 'webhook':
      return null;
    case 'file-watch':
      if (typeof trigger.path !== 'string' || !trigger.path.trim()) {
        return 'A folder or file path to watch is required';
      }
      if (!Array.isArray(trigger.events) || trigger.events.length === 0) {
        return 'At least one file event is required';
      }
      if (trigger.events.some(event => !FILE_EVENTS.includes(event))) {
        return `File events must be some of: ${FILE_EVENTS.join(', ')}`;
      }
      return null;
    case 'mcp-poll': {
      if (!trigger.serverName || !trigger.toolName) {
        return 'A server and tool are required';
      }
      if (trigger.cron) {
        const result = validateSchedule(trigger.cron, trigger.timezone);
        if (!result.valid) {
          return `Invalid schedule: ${result.error}`;
        }
      }
      if (trigger.evaluate?.mode === 'new-items' && !trigger.evaluate.idField?.trim()) {
        return 'An id field is required to detect new items';
      }
      if (
        (trigger.evaluate?.mode === 'llm-gate' || trigger.evaluate?.mode === 'flow-gate') &&
        !trigger.evaluate.condition?.trim()
      ) {
        return 'A condition is required for the AI to check';
      }
      if (trigger.evaluate?.mode === 'llm-gate' && !trigger.evaluate.modelId) {
        return 'A model is required to check the condition';
      }
      if (trigger.evaluate?.mode === 'flow-gate' && !trigger.evaluate.flowId) {
        return 'A flow is required to check the condition';
      }
      return null;
    }
    case 'mcp-event':
      if (trigger.source !== undefined && trigger.source !== 'events' && trigger.source !== 'claude-channel') {
        return 'Unknown event source';
      }
      if (!trigger.serverName) return 'A server is required';
      if (mcpEventSource(trigger) === 'events' && !trigger.eventName) {
        return 'A server and event are required';
      }
      if (trigger.delivery !== undefined && !MCP_EVENT_DELIVERY_MODES.includes(trigger.delivery)) {
        return 'Events arrive by push, poll or webhook';
      }
      if (trigger.steerConversationId !== undefined
        && (typeof trigger.steerConversationId !== 'string'
          || !FILE_RECORD_ID_RULE.pattern.test(trigger.steerConversationId))) {
        return 'The conversation to steer must be a conversation id';
      }
      return null;
    case 'url-watch': {
      try {
        const parsed = new URL(trigger.url ?? '');
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return 'The URL must start with http:// or https://';
        }
      } catch {
        return 'A valid URL is required';
      }
      const result = validateSchedule(trigger.cron, trigger.timezone);
      return result.valid ? null : `Invalid schedule: ${result.error}`;
    }
    case 'flow-event': {
      const src = trigger.source;
      const set = [src?.executionId, src?.flowId, src?.flowName, src?.personaId, src?.topic].filter(
        v => typeof v === 'string' && v.trim().length > 0
      );
      if (set.length !== 1) {
        return 'Choose exactly one source: a flow, a planned execution, or a signal topic';
      }
      // A topic source (issue #117) reacts to `signal` node emissions, which
      // have no completed/error status, so `on` is not required for it. A
      // flow/execution source still requires at least one terminal outcome.
      const isTopicSource = typeof src?.topic === 'string' && src.topic.trim().length > 0;
      if (!isTopicSource) {
        if (!Array.isArray(trigger.on) || trigger.on.length === 0) {
          return 'Select at least one outcome to react to (completed or error)';
        }
        if (trigger.on.some(s => s !== 'completed' && s !== 'error')) {
          return 'Outcomes must be "completed" or "error"';
        }
      }
      if (trigger.outputMatch?.regex) {
        try {
          new RegExp(trigger.outputMatch.regex);
        } catch (error) {
          return `Invalid output-match regex: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (
        trigger.maxChainDepth !== undefined &&
        (!Number.isInteger(trigger.maxChainDepth) || trigger.maxChainDepth < 1)
      ) {
        return 'Max chain depth must be a positive whole number';
      }
      if (
        trigger.minIntervalMs !== undefined &&
        (!Number.isFinite(trigger.minIntervalMs) || trigger.minIntervalMs < 0)
      ) {
        return 'Minimum interval must be zero or more milliseconds';
      }
      return null;
    }
    default:
      return 'Unknown trigger type';
  }
}
