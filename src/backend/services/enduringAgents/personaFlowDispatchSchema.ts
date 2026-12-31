import { APPROVAL_LEVELS, type RequestedApproval } from '@/shared/types/approval';
import { z } from 'zod';

import { FLOW_INVOCATION_SOURCES } from '@/backend/execution/flow/types';
import { LINKED_MACHINE_MARK } from '@/backend/services/fleet/fleetCaller';
import {
  EnduringAgentIdSchema,
  PERSONA_ACTIVITY_KINDS,
  PERSONA_ACTIVITY_SOURCE_KINDS,
  PERSONA_PRIORITIES,
  PersonaInstructionContextSchema,
} from '@/shared/types/enduringAgent';
import { USER_ID_PATTERN } from '@/shared/types/accounts';
import {
  parseMcpSkillUri,
} from '@/shared/types/mcp';

import {
  MemoryMaintenancePlanSchema,
  MemoryMaintenanceResultSchema,
} from './memoryMaintenance';

/**
 * Private durable-envelope version. Keeping the schema outside the dispatcher
 * lets retention validate and persist terminal records without invoking
 * dispatcher lifecycle notifications.
 */
export const PERSONA_FLOW_DISPATCH_SCHEMA_VERSION = 1 as const;

export const PERSONA_FLOW_DISPATCH_STATES = [
  'queued',
  'running',
  'waiting',
  'completed',
  'error',
  'cancelled',
] as const;

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

function isPlainJsonValue(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
  ) return true;
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.every((item) => isPlainJsonValue(item, seen));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.values(value).every((item) => item === undefined || isPlainJsonValue(item, seen));
  } finally {
    seen.delete(value);
  }
}

const JsonValueSchema = z.unknown().refine(isPlainJsonValue, {
  message: 'Value must be plain JSON without cycles, undefined list items, or non-finite numbers.',
});

const McpSkillSelectionSchema = z.object({
  serverName: z.string()
    .trim()
    .min(1)
    .max(512)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
      message: 'MCP Skill server name must not contain control characters.',
    }),
  skillUri: z.string()
    .trim()
    .min(1)
    .max(4_096)
    .refine((value) => {
      try {
        parseMcpSkillUri(value);
        return true;
      } catch {
        return false;
      }
    }, { message: 'MCP Skill URI must identify a valid SKILL.md.' }),
  manifestDigest: z.string().regex(
    /^sha256:[0-9a-f]{64}$/,
    'MCP Skill manifest digest must be sha256 followed by 64 lowercase hex characters.',
  ),
}).strict();

/** A chat says itself when it asks, so only yes and no stand here. The new chat of an automation gets its level from here. */
const levelOfRun = (level: RequestedApproval, automationId?: string): boolean | 'matters' =>
  level === 'matters' && automationId ? level : level !== false && level !== 'never';

export const SerializableFlowRunInputSchema = z.object({
  messages: z.array(JsonValueSchema).optional(),
  mcpAppContexts: JsonValueSchema.optional(),
  mcpSkillSelections: z.array(McpSkillSelectionSchema)
    .optional(),
  prompt: z.string().optional(),
  processNodeId: z.string().trim().min(1).optional(),
  variables: z.record(z.string(), JsonValueSchema).optional(),
  mode: z.enum(['ephemeral', 'conversation']).optional(),
  conversationId: EnduringAgentIdSchema.optional(),
  runId: EnduringAgentIdSchema.optional(),
  title: z.string().optional(),
  flujo: z.boolean().optional(),
  requireApproval: z.union([z.boolean(), z.enum(APPROVAL_LEVELS)]).optional(),
  debug: z.boolean().optional(),
  continueDebug: z.boolean().optional(),
  resumeAsNewTurn: z.boolean().optional(),
  todos: z.array(z.string()).optional(),
  userTurn: z.boolean().optional(),
  parentRunId: EnduringAgentIdSchema.optional(),
  lane: JsonValueSchema.optional(),
  depth: z.number().int().nonnegative().optional(),
  source: z.enum(FLOW_INVOCATION_SOURCES),
  plannedExecutionId: EnduringAgentIdSchema.optional(),
  plannedExecutionName: z.string().optional(),
  superExclusive: z.boolean().optional(),
  chainDepth: z.number().int().nonnegative().optional(),
  onApprovalRequired: z.enum(['auto', 'fail', 'pause']).optional(),
  meetingParticipant: JsonValueSchema.optional(),
  meetingTurn: JsonValueSchema.optional(),
}).strict().superRefine((input, ctx) => {
  if (input.source === 'meeting' && (!input.meetingParticipant || !input.meetingTurn)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Meeting dispatches require meetingParticipant and meetingTurn.',
    });
  }
}).transform(({ requireApproval: level, ...input }) => ({
  ...input,
  ...(level === undefined ? {} : { requireApproval: levelOfRun(level, input.plannedExecutionId) }),
}));

export const DispatchAdmissionSchema = z.object({
  kind: z.enum(PERSONA_ACTIVITY_KINDS),
  priority: z.enum(PERSONA_PRIORITIES),
  source: z.object({
    kind: z.enum(PERSONA_ACTIVITY_SOURCE_KINDS),
    sourceId: z.string().trim().min(1).max(512).optional(),
  }).strict(),
  behaviorSlotKey: z.string().trim().min(1).max(128).optional(),
  relationKey: z.string().trim().min(1).max(512).optional(),
  relatedAction: z.enum(['steer', 'coalesce']).optional(),
  summary: z.string().trim().max(20_000).optional(),
  notBefore: z.number().int().nonnegative().optional(),
  /** Only in assignments from before a task could change at any time. */
  assignmentExpectedUpdatedAt: z.number().int().nonnegative().optional(),
}).strict().superRefine((input, ctx) => {
  if (input.relatedAction && !input.relationKey) {
    ctx.addIssue({
      code: 'custom',
      message: 'relatedAction requires relationKey.',
      path: ['relationKey'],
    });
  }
});

const DispatchErrorSchema = z.object({
  code: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(4_000),
  at: z.number().int().nonnegative(),
}).strict();

/** The chat of the work holds the whole answer. */
export const DISPATCH_OUTPUT_MAX_CHARS = 20_000;

export const DispatchOutcomeSchema = z.object({
  status: z.enum([
    'completed',
    'error',
    'awaiting_tool_approval',
    'paused_debug',
    'running',
    'capped',
    'steered',
    'coalesced',
  ]),
  conversationId: EnduringAgentIdSchema.optional(),
  runId: EnduringAgentIdSchema.optional(),
  outputText: z.string().max(DISPATCH_OUTPUT_MAX_CHARS).optional(),
  finalAction: z.string().max(512).optional(),
  personaId: EnduringAgentIdSchema,
  activityId: EnduringAgentIdSchema,
  behaviorRevisionId: EnduringAgentIdSchema,
}).strict();

export const PersonaFlowDispatchRecordSchema = z.object({
  schemaVersion: z.literal(PERSONA_FLOW_DISPATCH_SCHEMA_VERSION),
  id: EnduringAgentIdSchema,
  workspaceId: z.string().trim().min(1).max(256),
  personaId: EnduringAgentIdSchema,
  idempotencyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(PERSONA_FLOW_DISPATCH_STATES),
  admission: DispatchAdmissionSchema,
  flowInput: SerializableFlowRunInputSchema.optional(),
  mailboxItemId: EnduringAgentIdSchema.optional(),
  routingDecision: z.enum([
    'duplicate',
    'queued',
    'steered',
    'coalesced',
    'interrupt_requested',
  ]).optional(),
  targetActivityId: EnduringAgentIdSchema.optional(),
  activityId: EnduringAgentIdSchema.optional(),
  behaviorRevisionId: EnduringAgentIdSchema.optional(),
  instructionContext: PersonaInstructionContextSchema.optional(),
  linkedMachine: z.string().regex(LINKED_MACHINE_MARK).optional(),
  startedBy: z.string().regex(USER_ID_PATTERN).optional(),
  maintenancePlan: MemoryMaintenancePlanSchema.optional(),
  maintenanceResult: MemoryMaintenanceResultSchema.optional(),
  memoryCandidateLimit: z.number().int().min(0).optional(),
  waitingReason: z.enum(['delivery', 'approval', 'debug', 'running', 'interrupted']).optional(),
  cancellationRequestedAt: z.number().int().nonnegative().optional(),
  cancellationReason: z.string().trim().min(1).max(512).optional(),
  cancellationControlId: EnduringAgentIdSchema.optional(),
  resumeRequestedAt: z.number().int().nonnegative().optional(),
  resumeSettledAt: z.number().int().nonnegative().optional(),
  resumeReason: z.enum(['approval', 'debug', 'manual']).optional(),
  resumeFromWaitingReason: z.enum(['approval', 'debug', 'running', 'interrupted']).optional(),
  resumePreparationRequired: z.boolean().optional(),
  outcome: DispatchOutcomeSchema.optional(),
  error: DispatchErrorSchema.optional(),
  lastError: DispatchErrorSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  completedAt: z.number().int().nonnegative().optional(),
  terminalProjectionsSettledAt: z.number().int().nonnegative().optional(),
  compactedAt: z.number().int().nonnegative().optional(),
}).strict().superRefine((record, ctx) => {
  const terminal = record.state === 'completed'
    || record.state === 'error'
    || record.state === 'cancelled';
  if (!record.flowInput && record.state !== 'error' && record.compactedAt === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Only an error recovery or compacted record may omit flowInput.' });
  }
  if (record.compactedAt !== undefined && !terminal) {
    ctx.addIssue({ code: 'custom', message: 'Only a terminal dispatch may be compacted.' });
  }
  if (record.state === 'running' && (!record.activityId || !record.behaviorRevisionId)) {
    ctx.addIssue({ code: 'custom', message: 'A running dispatch requires Activity and revision ids.' });
  }
  if (record.instructionContext && (
    record.instructionContext.personaId !== record.personaId
    || record.instructionContext.activityId !== record.activityId
    || record.instructionContext.behaviorRevisionId !== record.behaviorRevisionId
  )) {
    ctx.addIssue({
      code: 'custom',
      message: 'A frozen instruction context must match the dispatch attribution triple.',
      path: ['instructionContext'],
    });
  }
  if (record.maintenancePlan && (
    record.admission.kind !== 'maintenance'
    || record.admission.source.kind !== 'maintenance'
    || record.admission.source.sourceId !== record.maintenancePlan.sourceActivityId
  )) {
    ctx.addIssue({
      code: 'custom',
      message: 'A maintenance evidence plan must match its maintenance Activity source.',
      path: ['maintenancePlan'],
    });
  }
  if (record.maintenanceResult && record.admission.kind !== 'maintenance') {
    ctx.addIssue({
      code: 'custom',
      message: 'Only a maintenance dispatch may carry a maintenance result.',
      path: ['maintenanceResult'],
    });
  }
  if (record.cancellationControlId && record.cancellationRequestedAt === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'A cancellation control identity requires a durable cancellation request.',
      path: ['cancellationControlId'],
    });
  }
  if (record.state === 'waiting' && !record.waitingReason) {
    ctx.addIssue({ code: 'custom', message: 'A waiting dispatch requires waitingReason.' });
  }
  if (record.state !== 'waiting' && record.waitingReason) {
    ctx.addIssue({ code: 'custom', message: 'Only a waiting dispatch may carry waitingReason.' });
  }
  if (record.state === 'error' && !record.error) {
    ctx.addIssue({ code: 'custom', message: 'An errored dispatch requires a sanitized error.' });
  }
  if (record.state !== 'error' && record.error) {
    ctx.addIssue({ code: 'custom', message: 'Only an errored dispatch may carry error.' });
  }
  if (terminal && record.completedAt === undefined) {
    ctx.addIssue({ code: 'custom', message: 'A terminal dispatch requires completedAt.' });
  }
  if (!terminal && record.completedAt !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'A non-terminal dispatch cannot carry completedAt.' });
  }
  if (record.terminalProjectionsSettledAt !== undefined && !terminal) {
    ctx.addIssue({
      code: 'custom',
      message: 'Only a terminal dispatch may settle terminal projections.',
    });
  }
  if (
    record.terminalProjectionsSettledAt !== undefined
    && record.completedAt !== undefined
    && record.terminalProjectionsSettledAt < record.completedAt
  ) {
    ctx.addIssue({
      code: 'custom',
      message: 'Terminal projections cannot settle before dispatch completion.',
    });
  }
});
