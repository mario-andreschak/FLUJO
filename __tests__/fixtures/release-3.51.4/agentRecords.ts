/**
 * How FLUJO 3.51.4 reads the records of an agent with memory, copied from its source. It takes no field it does not know:
 * one such field in one record, and the agent cannot work any more after going back to that version.
 */
import { z } from 'zod';

const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Time = z.number().int().nonnegative();
const Text = (max: number) => z.string().trim().min(1).max(max);

const isJson = (value: unknown): boolean => value === null || typeof value === 'string' || typeof value === 'boolean'
  || (typeof value === 'number' ? Number.isFinite(value) : typeof value === 'object' && Object.values(value).every(isJson));
const Json = z.unknown().refine(isJson);

export const LeaseRecord = z.object({
  schemaVersion: z.literal(1),
  id: Id,
  workspaceId: Text(256),
  personaId: Id,
  activityId: Id,
  holderId: Id,
  status: z.enum(['active', 'released', 'expired']),
  fencingToken: z.number().int().positive(),
  acquiredAt: Time,
  renewedAt: Time,
  expiresAt: Time,
  releasedAt: Time.optional(),
  compactedAt: Time.optional(),
}).strict();

const FlowInput = z.object({
  messages: z.array(Json).optional(),
  mcpAppContexts: Json.optional(),
  mcpSkillSelections: z.array(Json).optional(),
  prompt: z.string().optional(),
  processNodeId: Text(Infinity).optional(),
  variables: z.record(z.string(), Json).optional(),
  mode: z.enum(['ephemeral', 'conversation']).optional(),
  conversationId: Id.optional(),
  runId: Id.optional(),
  title: z.string().optional(),
  flujo: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  debug: z.boolean().optional(),
  continueDebug: z.boolean().optional(),
  resumeAsNewTurn: z.boolean().optional(),
  userTurn: z.boolean().optional(),
  parentRunId: Id.optional(),
  lane: Json.optional(),
  depth: z.number().int().nonnegative().optional(),
  source: z.string(),
  plannedExecutionId: Id.optional(),
  plannedExecutionName: z.string().optional(),
  chainDepth: z.number().int().nonnegative().optional(),
  onApprovalRequired: z.enum(['auto', 'fail', 'pause']).optional(),
  meetingParticipant: Json.optional(),
  meetingTurn: Json.optional(),
}).strict();

const Failure = z.object({ code: Text(128), message: Text(4_000), at: Time }).strict();

export const WorkRecord = z.object({
  schemaVersion: z.literal(1),
  id: Id,
  workspaceId: Text(256),
  personaId: Id,
  idempotencyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(['queued', 'running', 'waiting', 'completed', 'error', 'cancelled']),
  admission: z.object({
    kind: z.string(),
    priority: z.string(),
    source: z.object({ kind: z.string(), sourceId: Text(512).optional() }).strict(),
    behaviorSlotKey: Text(128).optional(),
    relationKey: Text(512).optional(),
    relatedAction: z.enum(['steer', 'coalesce']).optional(),
    summary: z.string().max(20_000).optional(),
    notBefore: Time.optional(),
    assignmentExpectedUpdatedAt: Time.optional(),
  }).strict(),
  flowInput: FlowInput.optional(),
  mailboxItemId: Id.optional(),
  routingDecision: z.enum(['duplicate', 'queued', 'steered', 'coalesced', 'interrupt_requested']).optional(),
  targetActivityId: Id.optional(),
  activityId: Id.optional(),
  behaviorRevisionId: Id.optional(),
  instructionContext: Json.optional(),
  linkedMachine: z.string().regex(/^m_[A-Za-z0-9]{26}$/).optional(),
  maintenancePlan: Json.optional(),
  maintenanceResult: Json.optional(),
  memoryCandidateLimit: z.number().int().min(0).max(3).optional(),
  waitingReason: z.enum(['delivery', 'approval', 'debug', 'running', 'interrupted']).optional(),
  cancellationRequestedAt: Time.optional(),
  cancellationReason: Text(512).optional(),
  cancellationControlId: Id.optional(),
  resumeRequestedAt: Time.optional(),
  resumeSettledAt: Time.optional(),
  resumeReason: z.enum(['approval', 'debug', 'manual']).optional(),
  resumeFromWaitingReason: z.enum(['approval', 'debug', 'running', 'interrupted']).optional(),
  resumePreparationRequired: z.boolean().optional(),
  outcome: z.object({
    status: z.enum(['completed', 'error', 'awaiting_tool_approval', 'paused_debug', 'running', 'capped', 'steered', 'coalesced']),
    conversationId: Id.optional(),
    runId: Id.optional(),
    outputText: z.string().max(20_000).optional(),
    finalAction: z.string().max(512).optional(),
    personaId: Id,
    activityId: Id,
    behaviorRevisionId: Id,
  }).strict().optional(),
  error: Failure.optional(),
  lastError: Failure.optional(),
  createdAt: Time,
  updatedAt: Time,
  startedAt: Time.optional(),
  completedAt: Time.optional(),
  terminalProjectionsSettledAt: Time.optional(),
  compactedAt: Time.optional(),
}).strict();
