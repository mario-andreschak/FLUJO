import type { PersonaAttribution } from './enduringAgent/enduringAgent';
import { isFlujoNoticeKind, type FlujoNoticeKind } from './flujoNotice';
import type { ModelAllowance } from './model/allowance';

export const STATISTICS_SCHEMA_VERSION = 1 as const;

/**
 * Hard ceiling for every persisted numeric metadata value (byte counts,
 * character counts, phase durations). Keeps a single corrupted or hostile
 * producer from writing unbounded numbers into a partition.
 */
export const STATISTICS_MAX_METRIC_VALUE = 1e15;

export const STATISTICS_RUN_SOURCES = [
  'chat', 'schedule', 'trigger', 'subflow', 'meeting', 'api', 'mcp', 'internal', 'internal-tool',
] as const;
export type StatisticsRunSource = typeof STATISTICS_RUN_SOURCES[number];

export type StatisticsRunOutcome = 'completed' | 'error' | 'capped' | 'cancelled';
export type StatisticsOperationOutcome = 'completed' | 'error' | 'cancelled';

/**
 * Subflow calls can outlive their parent (detached mode) or die with the
 * process, so they carry two extra terminal states that must never be folded
 * into successes or failures.
 */
export type StatisticsSubflowOutcome =
  | StatisticsOperationOutcome
  | 'timeout'
  | 'incomplete';

export type StatisticsErrorClass =
  | 'authentication'
  | 'authorization'
  | 'cancelled'
  | 'configuration'
  | 'context_limit'
  | 'network'
  | 'provider'
  | 'rate_limit'
  | 'timeout'
  | 'validation'
  | 'unknown';

export type StatisticsSkipReason =
  | 'disabled'
  | 'deleted'
  | 'duplicate'
  | 'encryption_locked'
  | 'exclusive_lock'
  | 'ineligible'
  | 'overlap'
  | 'paused'
  | 'queue_full'
  | 'unknown';

/**
 * Normalized payload shape categories. Raw MIME types, file names, and
 * payloads are never persisted; only this bounded allowlist is.
 */
export type StatisticsContentCategory =
  | 'json'
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'binary'
  | 'multipart'
  | 'empty'
  | 'unknown';

/**
 * Explicit cache semantics. `unsupported` means the provider/tool cannot report
 * cache behaviour at all, `unknown` means it could but did not for this call.
 * Only `hit`/`miss`/`write` participate in hit-rate denominators.
 */
export type StatisticsCacheOutcome =
  | 'hit'
  | 'miss'
  | 'write'
  | 'mixed'
  | 'unsupported'
  | 'unknown';

export type StatisticsSubflowMode = 'inline' | 'detached' | 'graph' | 'fanout' | 'unknown';

/**
 * Timing phases. Phases are measured from real execution boundaries only and
 * may overlap (a tool phase can contain a nested subflow phase), so they must
 * never be summed into a single wall-clock total.
 */
export type StatisticsPhase =
  | 'queue'
  | 'approval'
  | 'provider'
  | 'tool'
  | 'narration'
  | 'engine'
  | 'subflowWait'
  | 'subflowExecution';

export type StatisticsPhaseTimings = Partial<Record<StatisticsPhase, number>>;

/** Metadata-only description of a request/response pair. Never its content. */
export interface StatisticsPayloadMetadata {
  requestBytes?: number;
  responseBytes?: number;
  requestChars?: number;
  responseChars?: number;
  requestCategory?: StatisticsContentCategory;
  responseCategory?: StatisticsContentCategory;
}

/**
 * Opaque revision identities. Either an immutable saved-configuration ID or a
 * local deterministic fingerprint; the configuration content itself is never
 * persisted.
 */
export interface StatisticsRevisions {
  flowRevisionId?: string;
  promptRevisionId?: string;
  nodeConfigRevisionId?: string;
  toolDefinitionRevisionId?: string;
}

export interface StatisticsSnapshot {
  id: string;
  name?: string;
}

export interface StatisticsUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  contextWindow?: number;
  /** Dollars the AI server itself reported for the call (OpenRouter does); never estimated. */
  reportedCostUsd?: number;
}

/**
 * What a run is about, written on each of its records. A record can then be
 * counted for its agent, chat and person on its own, also when the run
 * started on another day.
 */
export interface StatisticsRunContext {
  source?: StatisticsRunSource;
  flow?: StatisticsSnapshot;
  plannedExecution?: StatisticsSnapshot;
  conversationId?: string;
  /** The signed-in person the run works for. */
  personId?: string;
  parentRunId?: string;
  flowRevisionId?: string;
  startedAt?: string;
}

interface StatisticsEventBase {
  schemaVersion: typeof STATISTICS_SCHEMA_VERSION;
  eventId: string;
  timestamp: string;
  runId: string;
  personaAttribution?: PersonaAttribution;
  run?: StatisticsRunContext;
}

export interface RunStartedStatisticsEvent extends StatisticsEventBase {
  type: 'run.started';
  source: StatisticsRunSource;
  flow: StatisticsSnapshot;
  plannedExecution?: StatisticsSnapshot;
  conversationId?: string;
  parentRunId?: string;
  parentNodeId?: string;
  revisions?: StatisticsRevisions;
}

export interface RunPausedStatisticsEvent extends StatisticsEventBase {
  type: 'run.paused';
  source: StatisticsRunSource;
  flow: StatisticsSnapshot;
  plannedExecution?: StatisticsSnapshot;
  pauseKind: 'approval' | 'debug';
  durationMs: number;
  parentRunId?: string;
  parentNodeId?: string;
  revisions?: StatisticsRevisions;
  phases?: StatisticsPhaseTimings;
}

export interface RunFinishedStatisticsEvent extends StatisticsEventBase {
  type: 'run.finished';
  source: StatisticsRunSource;
  flow: StatisticsSnapshot;
  plannedExecution?: StatisticsSnapshot;
  outcome: StatisticsRunOutcome;
  durationMs: number;
  errorClass?: StatisticsErrorClass;
  usage?: StatisticsUsage;
  parentRunId?: string;
  parentNodeId?: string;
  revisions?: StatisticsRevisions;
  phases?: StatisticsPhaseTimings;
}

export interface NodeVisitStatisticsEvent extends StatisticsEventBase {
  type: 'node.visit';
  flow: StatisticsSnapshot;
  node: StatisticsSnapshot & { type?: string };
  outcome: StatisticsOperationOutcome;
  durationMs: number;
  errorClass?: StatisticsErrorClass;
  invocationId?: string;
  revisions?: StatisticsRevisions;
  phases?: StatisticsPhaseTimings;
}

export interface ModelAttemptStatisticsEvent extends StatisticsEventBase {
  type: 'model.attempt';
  node?: StatisticsSnapshot;
  model: StatisticsSnapshot;
  provider: StatisticsSnapshot;
  credentialId?: string;
  attempt: number;
  outcome: StatisticsOperationOutcome;
  durationMs: number;
  errorClass?: StatisticsErrorClass;
  usage?: StatisticsUsage;
  /** Stable id of the logical model call; retries share it. */
  invocationId?: string;
  /** Stable id of this single attempt. */
  attemptId?: string;
  cacheOutcome?: StatisticsCacheOutcome;
  payload?: StatisticsPayloadMetadata;
  phases?: StatisticsPhaseTimings;
  revisions?: StatisticsRevisions;
  /** The guidance level of the instructions the step sent (#1701). */
  guidance?: 'full' | 'light';
}

export interface ToolInvocationStatisticsEvent extends StatisticsEventBase {
  type: 'tool.invocation';
  node?: StatisticsSnapshot;
  tool: StatisticsSnapshot & { kind: 'handoff' | 'mcp' | 'resource' | 'synthetic' | 'unknown' };
  /** The app the tool belongs to. */
  provider?: StatisticsSnapshot;
  /** The machine the app runs on, when it is another one. */
  machineId?: string;
  outcome: StatisticsOperationOutcome;
  durationMs: number;
  errorClass?: StatisticsErrorClass;
  /**
   * Stable id of the logical tool invocation. Aggregation counts one logical
   * invocation per id even when several producers observe the same call.
   */
  invocationId?: string;
  payload?: StatisticsPayloadMetadata;
  cacheOutcome?: StatisticsCacheOutcome;
  phases?: StatisticsPhaseTimings;
  revisions?: StatisticsRevisions;
}

export interface SubflowInvocationStatisticsEvent extends StatisticsEventBase {
  type: 'subflow.invocation';
  /** The PARENT logical run id; the child run reports its own lifecycle. */
  node?: StatisticsSnapshot;
  subflow: StatisticsSnapshot;
  mode: StatisticsSubflowMode;
  outcome: StatisticsSubflowOutcome;
  durationMs: number;
  waitMs?: number;
  childRunId?: string;
  invocationId?: string;
  errorClass?: StatisticsErrorClass;
  phases?: StatisticsPhaseTimings;
}

/** FLUJO steered a model mid-run (#1701): one record per nudge or retry. */
export interface ModelSteeringStatisticsEvent extends StatisticsEventBase {
  type: 'model.steering';
  kind: FlujoNoticeKind;
  node?: StatisticsSnapshot;
  model?: StatisticsSnapshot;
}

export interface SchedulerFireStatisticsEvent extends StatisticsEventBase {
  type: 'scheduler.fire';
  source: 'schedule';
  plannedExecution: StatisticsSnapshot;
  outcome: 'fired' | 'queued';
  conversationId?: string;
}

export interface SchedulerSkipStatisticsEvent extends StatisticsEventBase {
  type: 'scheduler.skip';
  source: 'schedule';
  plannedExecution: StatisticsSnapshot;
  reason: StatisticsSkipReason;
}

export type StatisticsEvent =
  | RunStartedStatisticsEvent
  | RunPausedStatisticsEvent
  | RunFinishedStatisticsEvent
  | NodeVisitStatisticsEvent
  | ModelAttemptStatisticsEvent
  | ToolInvocationStatisticsEvent
  | SubflowInvocationStatisticsEvent
  | ModelSteeringStatisticsEvent
  | SchedulerFireStatisticsEvent
  | SchedulerSkipStatisticsEvent;

const RUN_SOURCES = new Set<StatisticsRunSource>(STATISTICS_RUN_SOURCES);
const RUN_OUTCOMES = new Set<StatisticsRunOutcome>(['completed', 'error', 'capped', 'cancelled']);
const OPERATION_OUTCOMES = new Set<StatisticsOperationOutcome>(['completed', 'error', 'cancelled']);
const SUBFLOW_OUTCOMES = new Set<StatisticsSubflowOutcome>([
  'completed', 'error', 'cancelled', 'timeout', 'incomplete',
]);
export const STATISTICS_ERROR_CLASSES = [
  'authentication', 'authorization', 'cancelled', 'configuration', 'context_limit',
  'network', 'provider', 'rate_limit', 'timeout', 'validation', 'unknown',
] as const;
const ERROR_CLASSES = new Set<StatisticsErrorClass>(STATISTICS_ERROR_CLASSES);
const SKIP_REASONS = new Set<StatisticsSkipReason>([
  'disabled', 'deleted', 'duplicate', 'encryption_locked', 'exclusive_lock',
  'ineligible', 'overlap', 'paused', 'queue_full', 'unknown',
]);
const TOOL_KINDS = new Set<ToolInvocationStatisticsEvent['tool']['kind']>([
  'handoff', 'mcp', 'resource', 'synthetic', 'unknown',
]);
export const STATISTICS_CONTENT_CATEGORIES = [
  'json', 'text', 'image', 'audio', 'video', 'binary', 'multipart', 'empty', 'unknown',
] as const;
const CONTENT_CATEGORIES = new Set<StatisticsContentCategory>(STATISTICS_CONTENT_CATEGORIES);
export const STATISTICS_CACHE_OUTCOMES = [
  'hit', 'miss', 'write', 'mixed', 'unsupported', 'unknown',
] as const;
const CACHE_OUTCOMES = new Set<StatisticsCacheOutcome>(STATISTICS_CACHE_OUTCOMES);
export const STATISTICS_SUBFLOW_MODES = [
  'inline', 'detached', 'graph', 'fanout', 'unknown',
] as const;
const SUBFLOW_MODES = new Set<StatisticsSubflowMode>(STATISTICS_SUBFLOW_MODES);
export const STATISTICS_PHASES = [
  'queue', 'approval', 'provider', 'tool', 'narration', 'engine',
  'subflowWait', 'subflowExecution',
] as const;
const PHASES = new Set<StatisticsPhase>(STATISTICS_PHASES);

/** Correlation/revision identifiers are opaque and strictly bounded. */
const SAFE_METADATA_ID = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/;
const SAFE_PERSONA_ATTRIBUTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Non-negative, finite, and capped so a single record cannot skew aggregates. */
function boundedNumber(value: unknown): number | undefined {
  const number = nonNegativeNumber(value);
  return number === undefined ? undefined : Math.min(number, STATISTICS_MAX_METRIC_VALUE);
}

function metadataId(value: unknown): string | undefined {
  const text = stringValue(value);
  return text && SAFE_METADATA_ID.test(text) ? text : undefined;
}

function snapshot(value: unknown): StatisticsSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const id = stringValue(record.id);
  if (!id) return undefined;
  const name = stringValue(record.name);
  return name ? { id, name } : { id };
}

function usage(value: unknown): StatisticsUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const result: StatisticsUsage = {};
  const fields = [
    'inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens',
    'cacheWriteTokens', 'contextWindow',
  ] as const;
  for (const field of fields) {
    const number = nonNegativeNumber(source[field]);
    if (number !== undefined) result[field] = number;
  }
  const reportedCostUsd = boundedNumber(source.reportedCostUsd);
  if (reportedCostUsd !== undefined) result.reportedCostUsd = reportedCostUsd;
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Only allowlisted phases with bounded non-negative durations survive. */
function phaseTimings(value: unknown): StatisticsPhaseTimings | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const result: StatisticsPhaseTimings = {};
  for (const phase of PHASES) {
    const number = boundedNumber(source[phase]);
    if (number !== undefined) result[phase] = number;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Sizes and normalized categories only; a raw MIME string is dropped. */
function payloadMetadata(value: unknown): StatisticsPayloadMetadata | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const result: StatisticsPayloadMetadata = {};
  const numbers = ['requestBytes', 'responseBytes', 'requestChars', 'responseChars'] as const;
  for (const field of numbers) {
    const number = boundedNumber(source[field]);
    if (number !== undefined) result[field] = number;
  }
  for (const field of ['requestCategory', 'responseCategory'] as const) {
    const category = source[field] as StatisticsContentCategory;
    if (CONTENT_CATEGORIES.has(category)) result[field] = category;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function revisionIds(value: unknown): StatisticsRevisions | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const result: StatisticsRevisions = {};
  const fields = [
    'flowRevisionId', 'promptRevisionId', 'nodeConfigRevisionId', 'toolDefinitionRevisionId',
  ] as const;
  for (const field of fields) {
    const id = metadataId(source[field]);
    if (id) result[field] = id;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function personaAttribution(value: unknown): PersonaAttribution | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.personaId !== 'string' || !SAFE_PERSONA_ATTRIBUTION_ID.test(source.personaId)) {
    return undefined;
  }
  const optionalId = (field: 'activityId' | 'behaviorRevisionId'): string | undefined => {
    const id = source[field];
    return typeof id === 'string' && SAFE_PERSONA_ATTRIBUTION_ID.test(id) ? id : undefined;
  };
  const activityId = optionalId('activityId');
  const behaviorRevisionId = optionalId('behaviorRevisionId');
  if ((source.activityId !== undefined && !activityId)
    || (source.behaviorRevisionId !== undefined && !behaviorRevisionId)) {
    return undefined;
  }
  return {
    personaId: source.personaId,
    ...(activityId ? { activityId } : {}),
    ...(behaviorRevisionId ? { behaviorRevisionId } : {}),
  };
}

function timestampValue(value: unknown): string | undefined {
  const timestamp = stringValue(value);
  return timestamp?.endsWith('Z') && Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined;
}

function runContext(value: unknown): StatisticsRunContext | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const flow = snapshot(record.flow);
  const plannedExecution = snapshot(record.plannedExecution);
  const conversationId = stringValue(record.conversationId);
  const personId = metadataId(record.personId);
  const parentRunId = metadataId(record.parentRunId);
  const flowRevisionId = metadataId(record.flowRevisionId);
  const startedAt = timestampValue(record.startedAt);
  const source = record.source as StatisticsRunSource;
  const result: StatisticsRunContext = {
    ...(RUN_SOURCES.has(source) ? { source } : {}),
    ...(flow ? { flow } : {}),
    ...(plannedExecution ? { plannedExecution } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(personId ? { personId } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(flowRevisionId ? { flowRevisionId } : {}),
    ...(startedAt ? { startedAt } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

function base(value: unknown): StatisticsEventBase & Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const eventId = stringValue(record.eventId);
  const timestamp = timestampValue(record.timestamp);
  const runId = stringValue(record.runId);
  if (
    record.schemaVersion !== STATISTICS_SCHEMA_VERSION
    || !eventId
    || !timestamp
    || !runId
  ) return undefined;
  return {
    ...record,
    schemaVersion: STATISTICS_SCHEMA_VERSION,
    eventId,
    timestamp,
    runId,
  };
}

/**
 * Strict metadata boundary for persistence and replay. Every event is rebuilt
 * from an explicit allowlist so extra request/content/error fields are dropped.
 *
 * All correlation, revision, payload-size, cache, and phase fields are OPTIONAL
 * additions to schema version 1: version-1 records written before they existed
 * still replay unchanged, and unknown future versions are still rejected.
 */
export function sanitizeStatisticsEvent(value: unknown): StatisticsEvent | undefined {
  const record = base(value);
  if (!record || typeof record.type !== 'string') return undefined;
  const attribution = personaAttribution(record.personaAttribution);
  const run = runContext(record.run);
  const common = {
    schemaVersion: STATISTICS_SCHEMA_VERSION,
    eventId: record.eventId,
    timestamp: record.timestamp,
    runId: record.runId,
    ...(attribution ? { personaAttribution: attribution } : {}),
    ...(run ? { run } : {}),
  } as const;
  const errorClass = ERROR_CLASSES.has(record.errorClass as StatisticsErrorClass)
    ? record.errorClass as StatisticsErrorClass
    : undefined;
  const parentRunId = metadataId(record.parentRunId);
  const parentNodeId = metadataId(record.parentNodeId);
  const invocationId = metadataId(record.invocationId);
  const revisions = revisionIds(record.revisions);
  const phases = phaseTimings(record.phases);
  const payload = payloadMetadata(record.payload);
  const cacheOutcome = CACHE_OUTCOMES.has(record.cacheOutcome as StatisticsCacheOutcome)
    ? record.cacheOutcome as StatisticsCacheOutcome
    : undefined;

  switch (record.type) {
    case 'run.started': {
      const source = record.source as StatisticsRunSource;
      const flow = snapshot(record.flow);
      if (!RUN_SOURCES.has(source) || !flow) return undefined;
      const plannedExecution = snapshot(record.plannedExecution);
      const conversationId = stringValue(record.conversationId);
      return { ...common, type: record.type, source, flow, ...(plannedExecution ? { plannedExecution } : {}), ...(conversationId ? { conversationId } : {}), ...(parentRunId ? { parentRunId } : {}), ...(parentNodeId ? { parentNodeId } : {}), ...(revisions ? { revisions } : {}) };
    }
    case 'run.paused': {
      const source = record.source as StatisticsRunSource;
      const flow = snapshot(record.flow);
      const durationMs = nonNegativeNumber(record.durationMs);
      const pauseKind = record.pauseKind === 'approval' || record.pauseKind === 'debug' ? record.pauseKind : undefined;
      if (!RUN_SOURCES.has(source) || !flow || durationMs === undefined || !pauseKind) return undefined;
      const plannedExecution = snapshot(record.plannedExecution);
      return { ...common, type: record.type, source, flow, pauseKind, durationMs, ...(plannedExecution ? { plannedExecution } : {}), ...(parentRunId ? { parentRunId } : {}), ...(parentNodeId ? { parentNodeId } : {}), ...(revisions ? { revisions } : {}), ...(phases ? { phases } : {}) };
    }
    case 'run.finished': {
      const source = record.source as StatisticsRunSource;
      const flow = snapshot(record.flow);
      const outcome = record.outcome as StatisticsRunOutcome;
      const durationMs = nonNegativeNumber(record.durationMs);
      if (!RUN_SOURCES.has(source) || !flow || !RUN_OUTCOMES.has(outcome) || durationMs === undefined) return undefined;
      const plannedExecution = snapshot(record.plannedExecution);
      const eventUsage = usage(record.usage);
      return { ...common, type: record.type, source, flow, outcome, durationMs, ...(plannedExecution ? { plannedExecution } : {}), ...(errorClass ? { errorClass } : {}), ...(eventUsage ? { usage: eventUsage } : {}), ...(parentRunId ? { parentRunId } : {}), ...(parentNodeId ? { parentNodeId } : {}), ...(revisions ? { revisions } : {}), ...(phases ? { phases } : {}) };
    }
    case 'node.visit': {
      const flow = snapshot(record.flow);
      const nodeBase = snapshot(record.node);
      const nodeType = record.node && typeof record.node === 'object' ? stringValue((record.node as Record<string, unknown>).type) : undefined;
      const outcome = record.outcome as StatisticsOperationOutcome;
      const durationMs = nonNegativeNumber(record.durationMs);
      if (!flow || !nodeBase || !OPERATION_OUTCOMES.has(outcome) || durationMs === undefined) return undefined;
      const node = nodeType ? { ...nodeBase, type: nodeType } : nodeBase;
      return { ...common, type: record.type, flow, node, outcome, durationMs, ...(errorClass ? { errorClass } : {}), ...(invocationId ? { invocationId } : {}), ...(revisions ? { revisions } : {}), ...(phases ? { phases } : {}) };
    }
    case 'model.attempt': {
      const model = snapshot(record.model);
      const provider = snapshot(record.provider);
      const node = snapshot(record.node);
      const attempt = record.attempt;
      const outcome = record.outcome as StatisticsOperationOutcome;
      const durationMs = nonNegativeNumber(record.durationMs);
      if (!model || !provider || !Number.isInteger(attempt) || (attempt as number) < 1 || !OPERATION_OUTCOMES.has(outcome) || durationMs === undefined) return undefined;
      const credentialId = stringValue(record.credentialId);
      const attemptId = metadataId(record.attemptId);
      const eventUsage = usage(record.usage);
      const guidance = record.guidance === 'full' || record.guidance === 'light' ? record.guidance : undefined;
      return { ...common, type: record.type, model, provider, attempt: attempt as number, outcome, durationMs, ...(guidance ? { guidance } : {}), ...(node ? { node } : {}), ...(credentialId ? { credentialId } : {}), ...(errorClass ? { errorClass } : {}), ...(eventUsage ? { usage: eventUsage } : {}), ...(invocationId ? { invocationId } : {}), ...(attemptId ? { attemptId } : {}), ...(cacheOutcome ? { cacheOutcome } : {}), ...(payload ? { payload } : {}), ...(phases ? { phases } : {}), ...(revisions ? { revisions } : {}) };
    }
    case 'tool.invocation': {
      const toolBase = snapshot(record.tool);
      const toolKind = record.tool && typeof record.tool === 'object' ? (record.tool as Record<string, unknown>).kind as ToolInvocationStatisticsEvent['tool']['kind'] : undefined;
      const outcome = record.outcome as StatisticsOperationOutcome;
      const durationMs = nonNegativeNumber(record.durationMs);
      if (!toolBase || !toolKind || !TOOL_KINDS.has(toolKind) || !OPERATION_OUTCOMES.has(outcome) || durationMs === undefined) return undefined;
      const node = snapshot(record.node);
      const provider = snapshot(record.provider);
      const machineId = metadataId(record.machineId);
      return { ...common, type: record.type, tool: { ...toolBase, kind: toolKind }, outcome, durationMs, ...(node ? { node } : {}), ...(provider ? { provider } : {}), ...(machineId ? { machineId } : {}), ...(errorClass ? { errorClass } : {}), ...(invocationId ? { invocationId } : {}), ...(payload ? { payload } : {}), ...(cacheOutcome ? { cacheOutcome } : {}), ...(phases ? { phases } : {}), ...(revisions ? { revisions } : {}) };
    }
    case 'subflow.invocation': {
      const subflow = snapshot(record.subflow);
      const mode = record.mode as StatisticsSubflowMode;
      const outcome = record.outcome as StatisticsSubflowOutcome;
      const durationMs = nonNegativeNumber(record.durationMs);
      if (!subflow || !SUBFLOW_MODES.has(mode) || !SUBFLOW_OUTCOMES.has(outcome) || durationMs === undefined) {
        return undefined;
      }
      const node = snapshot(record.node);
      const childRunId = metadataId(record.childRunId);
      const waitMs = boundedNumber(record.waitMs);
      return { ...common, type: record.type, subflow, mode, outcome, durationMs, ...(node ? { node } : {}), ...(childRunId ? { childRunId } : {}), ...(invocationId ? { invocationId } : {}), ...(waitMs !== undefined ? { waitMs } : {}), ...(errorClass ? { errorClass } : {}), ...(phases ? { phases } : {}) };
    }
    case 'model.steering': {
      if (!isFlujoNoticeKind(record.kind)) return undefined;
      const node = snapshot(record.node);
      const model = snapshot(record.model);
      return { ...common, type: record.type, kind: record.kind, ...(node ? { node } : {}), ...(model ? { model } : {}) };
    }
    case 'scheduler.fire': {
      const plannedExecution = snapshot(record.plannedExecution);
      const outcome = record.outcome === 'fired' || record.outcome === 'queued'
        ? record.outcome
        : undefined;
      if (record.source !== 'schedule' || !plannedExecution || !outcome) return undefined;
      const conversationId = stringValue(record.conversationId);
      return {
        ...common,
        type: record.type,
        source: 'schedule',
        plannedExecution,
        outcome,
        ...(conversationId ? { conversationId } : {}),
      };
    }
    case 'scheduler.skip': {
      const plannedExecution = snapshot(record.plannedExecution);
      const reason = record.reason as StatisticsSkipReason;
      if (record.source !== 'schedule' || !plannedExecution || !SKIP_REASONS.has(reason)) return undefined;
      return { ...common, type: record.type, source: 'schedule', plannedExecution, reason };
    }
    default:
      return undefined;
  }
}


/** Inclusive calendar days in the person's time zone. */
export interface StatisticsDateRange {
  from: string;
  to: string;
}

export const STATISTICS_STATUSES = ['completed', 'error', 'capped', 'cancelled', 'paused', 'skipped'] as const;
export type StatisticsStatusFilter = typeof STATISTICS_STATUSES[number];

/** All filter values are exact metadata identifiers; no display names are accepted. */
export interface StatisticsFilters {
  personaIds?: readonly string[];
  activityIds?: readonly string[];
  behaviorRevisionIds?: readonly string[];
  flowIds?: readonly string[];
  plannedExecutionIds?: readonly string[];
  sources?: readonly StatisticsRunSource[];
  statuses?: readonly StatisticsStatusFilter[];
  modelIds?: readonly string[];
  providerIds?: readonly string[];
  credentialIds?: readonly string[];
  nodeIds?: readonly string[];
  toolIds?: readonly string[];
  subflowIds?: readonly string[];
  subflowModes?: readonly StatisticsSubflowMode[];
  revisionIds?: readonly string[];
  cacheOutcomes?: readonly StatisticsCacheOutcome[];
  contentCategories?: readonly StatisticsContentCategory[];
  parentRunIds?: readonly string[];
  conversationIds?: readonly string[];
  personIds?: readonly string[];
  appIds?: readonly string[];
  machineIds?: readonly string[];
}

/** What rows of numbers can be made for. */
export const STATISTICS_DIMENSIONS = [
  'flows', 'plannedExecutions', 'models', 'providers', 'credentials', 'nodes', 'tools', 'subflows', 'revisions',
  'apps', 'machines', 'personas', 'people', 'chats',
] as const;
export type StatisticsDimension = typeof STATISTICS_DIMENSIONS[number];

/** The machine id of work this FLUJO did itself. */
export const STATISTICS_THIS_MACHINE = 'this';
/** The person id of runs nobody signed in for, as on a FLUJO with one person. */
export const STATISTICS_WORKSPACE_OWNER = 'workspace-owner';
/** The agent id of everything an AI did without a saved agent. */
export const STATISTICS_WITHOUT_AGENT = 'without-agent';

export const STATISTICS_SORT_FIELDS = [
  'activity', 'runs', 'errors', 'failureRate', 'tokens', 'cost', 'duration', 'providerAttempts', 'providerErrors', 'nodeVisits', 'toolCalls',
  'toolFailures', 'subflowCalls', 'cacheHitRate', 'requestBytes', 'responseBytes', 'id',
] as const;
export type StatisticsSortField = typeof STATISTICS_SORT_FIELDS[number];

export type StatisticsSortDirection = 'asc' | 'desc';

export interface StatisticsSort {
  field: StatisticsSortField;
  direction: StatisticsSortDirection;
}

export interface StatisticsAggregateRequest {
  range: StatisticsDateRange;
  /** IANA name of the person's time zone; days are UTC days without one. */
  timeZone?: string;
  filters?: StatisticsFilters;
  sort?: StatisticsSort;
  /** The rankings that are needed; every one without it. The fewer, the faster on a large history. */
  rankings?: ReadonlyArray<keyof StatisticsRankings>;
}

export interface StatisticsDurationTotals {
  count: number;
  totalMs: number;
  averageMs: number;
}

/** Percentiles are off by one percent at most. */
export interface StatisticsDurationMetrics extends StatisticsDurationTotals {
  p50Ms: number;
  p95Ms: number;
}

export interface StatisticsSizeTotals {
  count: number;
  totalBytes: number;
  averageBytes: number;
}

export interface StatisticsSizeMetrics extends StatisticsSizeTotals {
  p50Bytes: number;
  p95Bytes: number;
}

export interface StatisticsUsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  /** Finished model calls whose AI server sent no token counts; they add nothing above. */
  unreportedCalls?: number;
}

/**
 * Cache rates use an explicit denominator: `requests` counts only calls that
 * reported a hit, miss, or write. `unknown` (including `unsupported`) is
 * reported separately and never inflates or deflates the hit rate.
 */
export interface StatisticsCacheTotals {
  requests: number;
  hits: number;
  misses: number;
  writes: number;
  unknown: number;
  hitRate: number;
}

/** Dollars the AI servers reported themselves, and for how many calls; never estimated. */
export interface StatisticsCost {
  usd: number;
  calls: number;
}

export type StatisticsErrorClassTotals = Partial<Record<StatisticsErrorClass, number>>;
export type StatisticsContentCategoryTotals = Partial<Record<StatisticsContentCategory, number>>;

/** The numbers of one day, or of one agent, AI, app … */
export interface StatisticsNumbers {
  runs: number;
  successes: number;
  errors: number;
  capped: number;
  cancelled: number;
  paused: number;
  schedulerSkips: number;
  providerAttempts: number;
  providerErrors: number;
  nodeVisits: number;
  nodeErrors: number;
  toolCalls: number;
  toolFailures: number;
  usage: StatisticsUsageTotals;
  /** Absent when no AI server reported a price. */
  cost?: StatisticsCost;
  peakContextUtilization: number;
  runDuration: StatisticsDurationTotals;
  providerDuration: StatisticsDurationTotals;
  stepDuration: StatisticsDurationTotals;
  toolDuration: StatisticsDurationTotals;
  /** Parent-side subflow calls. Child runs are counted in `runs` separately. */
  subflowCalls: number;
  subflowFailures: number;
  /** Cancelled, timed-out, or never-terminated subflow calls. */
  subflowIncomplete: number;
  /** Runs that started but never produced a terminal or paused record. */
  runsIncomplete: number;
  subflowDuration: StatisticsDurationTotals;
  subflowWaitDuration: StatisticsDurationTotals;
  cache: StatisticsCacheTotals;
  toolPayload: { request: StatisticsSizeTotals; response: StatisticsSizeTotals };
  errorClasses: StatisticsErrorClassTotals;
  contentCategories: StatisticsContentCategoryTotals;
  phases: Partial<Record<StatisticsPhase, StatisticsDurationTotals>>;
  /** FLUJO nudges and retries by kind; absent when there were none. */
  steering?: Partial<Record<FlujoNoticeKind, number>>;
}

/** The numbers of a whole range, with percentiles. */
export interface StatisticsSummary extends StatisticsNumbers {
  runDuration: StatisticsDurationMetrics;
  providerDuration: StatisticsDurationMetrics;
  stepDuration: StatisticsDurationMetrics;
  toolDuration: StatisticsDurationMetrics;
  subflowDuration: StatisticsDurationMetrics;
  subflowWaitDuration: StatisticsDurationMetrics;
  toolPayload: { request: StatisticsSizeMetrics; response: StatisticsSizeMetrics };
  phases: Partial<Record<StatisticsPhase, StatisticsDurationMetrics>>;
}

export interface StatisticsDailyBucket {
  date: string;
  summary: StatisticsNumbers;
}

/** A common aggregate-only row used by every ranking dimension. */
export interface StatisticsRankingRow extends StatisticsNumbers {
  id: string;
  name?: string;
  /** The first of all days with it, for versions nobody gave a name. */
  since?: string;
  /** How an AI model is paid, when rows are AI models that still exist. */
  billing?: ModelAllowance['billing'];
  /** It was deleted. The name is the last one it had, as far as it is known. */
  isGone?: true;
  /** The other machine an AI model runs on, which pays for it. */
  paidBy?: string;
}

/** The first rows for everything but chats, which can be many thousands. */
export type StatisticsRankings = Record<Exclude<StatisticsDimension, 'chats'>, StatisticsRankingRow[]>;

/** What this person may also ask for. */
export interface StatisticsViewer {
  /** Who used how much is for the owners of the workspace, and only a question where there are several people. */
  seesPeople: boolean;
  /** Whoever looks after the whole FLUJO may add up all of its workspaces. */
  seesEveryWorkspace: boolean;
}

export interface StatisticsAggregateResponse {
  viewer?: StatisticsViewer;
  range: StatisticsDateRange;
  timeZone?: string;
  filters: StatisticsFilters;
  sort?: StatisticsSort;
  /** The first day there are numbers for. */
  firstDay: string | null;
  /** Set while older days are still being added up in the background: the numbers are right, but took longer. */
  isPreparing?: true;
  summary: StatisticsSummary;
  /** One entry per day, from the first day there are records of. */
  daily: StatisticsDailyBucket[];
  /** Empty for a ranking nobody asked for. */
  rankings: StatisticsRankings;
  /** Where `view=ranking` goes on, for each ranking that has more rows. */
  rankingCursors?: Partial<Record<keyof StatisticsRankings, string>>;
}

export interface StatisticsRankingRequest extends StatisticsAggregateRequest {
  dimension: StatisticsDimension;
  /** All workspaces of this FLUJO together. */
  everyWorkspace?: true;
  /** Only rows with one of these in their name or id. */
  search?: string[];
  cursor?: string;
  limit?: number;
}

export interface StatisticsRankingResponse {
  dimension: StatisticsDimension;
  rows: StatisticsRankingRow[];
  nextCursor?: string;
}

export type StatisticsDetailKind = 'runs' | 'tools' | 'subflows';

export interface StatisticsDetailRequest {
  range: StatisticsDateRange;
  timeZone?: string;
  filters?: StatisticsFilters;
  kind: StatisticsDetailKind;
  cursor?: string;
  limit?: number;
}

export interface StatisticsRunDetailRow {
  kind: 'run';
  runId: string;
  day: string;
  timestamp: string;
  personaAttribution?: PersonaAttribution;
  source?: StatisticsRunSource;
  flowId?: string;
  flowName?: string;
  plannedExecutionId?: string;
  parentRunId?: string;
  revisionId?: string;
  outcome?: StatisticsRunOutcome;
  status: StatisticsStatusFilter | 'incomplete';
  errorClass?: StatisticsErrorClass;
  durationMs?: number;
  providerAttempts: number;
  nodeVisits: number;
  toolCalls: number;
  toolFailures: number;
  subflowCalls: number;
  totalTokens: number;
}

export interface StatisticsToolDetailRow {
  kind: 'tool';
  runId: string;
  timestamp: string;
  invocationId?: string;
  toolId: string;
  toolName?: string;
  toolKind: ToolInvocationStatisticsEvent['tool']['kind'];
  nodeId?: string;
  providerId?: string;
  machineId?: string;
  outcome: StatisticsOperationOutcome;
  errorClass?: StatisticsErrorClass;
  durationMs: number;
  requestBytes?: number;
  responseBytes?: number;
  requestCategory?: StatisticsContentCategory;
  responseCategory?: StatisticsContentCategory;
  cacheOutcome?: StatisticsCacheOutcome;
}

export interface StatisticsSubflowDetailRow {
  kind: 'subflow';
  runId: string;
  timestamp: string;
  invocationId?: string;
  childRunId?: string;
  subflowId: string;
  subflowName?: string;
  mode: StatisticsSubflowMode;
  nodeId?: string;
  outcome: StatisticsSubflowOutcome;
  errorClass?: StatisticsErrorClass;
  durationMs: number;
  waitMs?: number;
}

export type StatisticsDetailRow =
  | StatisticsRunDetailRow
  | StatisticsToolDetailRow
  | StatisticsSubflowDetailRow;

export interface StatisticsDetailResponse {
  range: StatisticsDateRange;
  filters: StatisticsFilters;
  kind: StatisticsDetailKind;
  limit: number;
  rows: StatisticsDetailRow[];
  nextCursor?: string;
  total: number;
  /** Set when single calls before this day are gone because the disk is full; their totals remain. */
  recordsFrom?: string;
}

export type StatisticsComparisonMetric =
  | 'runs'
  | 'failureRate'
  | 'runDurationP95Ms'
  | 'totalTokens'
  | 'toolCalls'
  | 'toolFailureRate'
  | 'providerErrorRate'
  | 'cacheHitRate'
  | 'subflowFailureRate';

export interface StatisticsCohortSelector {
  revisionIds?: readonly string[];
  range?: StatisticsDateRange;
}

export interface StatisticsComparisonRequest {
  range: StatisticsDateRange;
  timeZone?: string;
  filters?: StatisticsFilters;
  baseline: StatisticsCohortSelector;
  candidate: StatisticsCohortSelector;
}

export interface StatisticsComparisonCohort {
  label: 'baseline' | 'candidate';
  range: StatisticsDateRange;
  revisionIds: readonly string[];
  /** Logical runs observed in the cohort; the sample size for every delta. */
  samples: number;
  summary: StatisticsSummary;
}

export interface StatisticsComparisonDelta {
  metric: StatisticsComparisonMetric;
  baseline: number;
  candidate: number;
  absoluteDelta: number;
  /** Null when the baseline value is zero, so no percentage is defined. */
  percentDelta: number | null;
}

export type StatisticsComparisonWarning =
  | 'insufficient_baseline_samples'
  | 'insufficient_candidate_samples'
  | 'observational_comparison'
  | 'different_ranges';

export interface StatisticsComparisonResponse {
  filters: StatisticsFilters;
  baseline: StatisticsComparisonCohort;
  candidate: StatisticsComparisonCohort;
  deltas: StatisticsComparisonDelta[];
  warnings: StatisticsComparisonWarning[];
}

/** What the Usage page shows of the chosen days, in one answer. */
export interface StatisticsUsageResponse {
  range: StatisticsDateRange;
  timeZone: string;
  filters: StatisticsFilters;
  /** The first day there are numbers for. */
  firstDay: string | null;
  /** Set while older days are still being added up in the background: the numbers are right, but took longer. */
  isPreparing?: true;
  /** Durable records not included in the totals yet because storage is unavailable. */
  pendingEvents?: number;
  total: StatisticsSummary;
  /** The days on which something happened. */
  daily: StatisticsDailyBucket[];
  /** AI services that reported prices in this range. */
  costs: Array<{ id: string; name?: string } & StatisticsCost>;
  by: StatisticsDimension;
  viewer?: StatisticsViewer;
  rows: StatisticsRankingRow[];
  /** `view=ranking` with this cursor goes on. */
  nextCursor?: string;
}
