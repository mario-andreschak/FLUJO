import { AsyncLocalStorage } from 'node:async_hooks';
import { revisionWithAppNames } from '@/backend/execution/flow/appNamesInChat';
import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import { createHash, randomUUID } from 'crypto';
import { BACKGROUND_PAUSE_RETRY_MS, backgroundWorkPause } from '@/backend/services/accounts/background';
import { continueWorkOf, currentAccountPrincipal, currentStarter, runForAutomationStarter } from '@/backend/services/accounts/context';
import { bindPersonaNativeOriginalAuthority } from '@/backend/execution/flow/handlers/nativeOriginalHost';
import { captureOriginalOwnerAuthority, runOriginalOwnerNativeFlow } from '@/backend/services/originalOwner/producer';
import { limitedMachine, linkedMachineMark, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { OriginalOwnerError, ownerDigest, OWNER_ACCOUNT_MISSING } from '@/backend/services/originalOwner/types';
import { createHeldReadScope } from '@/backend/execution/flow/heldReadScope';

const authorityRegistryRoot = globalThis as typeof globalThis & { __flujoPersonaFlowAuthorities?: WeakSet<object> };
const personaFlowAuthorities = authorityRegistryRoot.__flujoPersonaFlowAuthorities ??= new WeakSet<object>();
export interface PersonaFlowAuthorityIdentity {
  readonly workspaceId: string; readonly personaId: string; readonly activityId: string;
  readonly dispatchId: string; readonly taskId?: string; readonly revisionId: string;
  readonly leaseEpoch: string; readonly conversationId: string; readonly runId: string; readonly flowDigest: string;
}
const identityRoot = globalThis as typeof globalThis & {
  __flujoPersonaFlowAuthorityIdentities?: WeakMap<object, Readonly<PersonaFlowAuthorityIdentity>>;
};
const flowAuthorityIdentities = identityRoot.__flujoPersonaFlowAuthorityIdentities ??= new WeakMap();
/** Read-only intrinsic identity; only the live dispatcher writes this registry. */
export function getPersonaFlowAuthorityIdentity(authority: FlowExecutionAuthority): Readonly<PersonaFlowAuthorityIdentity> | undefined {
  assertPersonaFlowExecutionAuthority(authority);
  return flowAuthorityIdentities.get(authority);
}
export type HeldFlowReadAssertion = (additionalCheck?: () => Promise<void>) => Promise<void>;
type HeldFlowReadRunner = <T>(task: (assertCurrent: HeldFlowReadAssertion) => Promise<T>) => Promise<T>;
const heldReadRoot = globalThis as typeof globalThis & { __flujoPersonaHeldReads?: WeakMap<object, HeldFlowReadRunner> };
const heldFlowReadRunners = heldReadRoot.__flujoPersonaHeldReads ??= new WeakMap();

/** Pure membership only: no authority callbacks, state reads or private guards. */
export function supportsPersonaHeldReadIssuer(value: unknown): value is FlowExecutionAuthority {
  return typeof value === 'object' && value !== null
    && personaFlowAuthorities.has(value) && heldFlowReadRunners.has(value);
}

export function assertPersonaHeldReadIssuer(authority: FlowExecutionAuthority): void {
  assertPersonaFlowExecutionAuthority(authority);
  if (!heldFlowReadRunners.has(authority)) throw new Error('Persona authority does not support held reads.');
}

/** Dispatcher-only issuer lookup; lookalike and inherited authorities cannot mint a scope. */
export async function readWithPersonaFlowAuthority<T>(
  authority: FlowExecutionAuthority,
  task: (assertCurrent: HeldFlowReadAssertion) => Promise<T>,
): Promise<T> {
  assertPersonaHeldReadIssuer(authority);
  const runner = heldFlowReadRunners.get(authority);
  if (!runner) throw new Error('Persona authority does not support held reads.');
  return runner(task);
}
/** Provenance only: the live lease and goal must still be checked on every use. */
export function assertPersonaFlowExecutionAuthority(value: unknown): asserts value is FlowExecutionAuthority {
  if (!value || typeof value !== 'object' || !personaFlowAuthorities.has(value) || !Object.isFrozen(value)) {
    throw new Error('A dispatcher-owned Persona Flow authority is required.');
  }
}

import { z } from 'zod';

import {
  runFlow,
  type FlowRunInput,
  type FlowRunResult,
} from '@/backend/execution/flow/runFlow';
import { readConversationLog, withConversationLogEvents } from '@/backend/execution/flow/conversationLog';
import { buildBehaviorToolRegistry } from '@/backend/execution/flow/handlers/behaviorToolInvocation';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { lendExecutionAuthority } from '@/backend/execution/flow/executionAuthority';
import { isInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { chatSaved } from '@/backend/execution/flow/saveChatLater';
import { isConversationDeleted } from '@/backend/execution/flow/cancellation';
import { isWaitingForPerson } from '@/backend/execution/flow/pendingInputs';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { parkWhenOnlyWaits } from '@/backend/execution/flow/runParking';
import {
  enqueueSteeringMessage,
  peekSteeringMessages,
} from '@/backend/execution/flow/steeringInbox';
import type {
  FlowExecutionAuthority,
  SharedState,
} from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import {
  PERSONA_MEMORY_GATEWAY_SERVER,
  PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL,
} from '@/shared/types/enduringAgent/personaMemoryGateway';
import {
  MEMORY_UPKEEP_ROLE,
  EnduringAgentIdSchema,
  MemorySourceRefSchema,
  PERSONA_ACTIVITY_BLOCKER_KINDS,
  PERSONA_ACTIVITY_OUTCOME_RESOLUTIONS,
  PERSONA_PRIORITIES,
  PersonaActivityOutcomeSchema,
  PersonaInstructionContextSchema,
  type BehaviorRevision,
  type MemoryItem,
  type Persona,
  type PersonaActivity,
  type PersonaActivityKind,
  type PersonaActivityOutcome,
  type PersonaActivitySource,
  type PersonaAttribution,
  type PersonaInstructionContext,
  type PersonaLease,
  type PersonaMailboxItem,
  type PersonaPriority,
  type RoleVersion,
} from '@/shared/types/enduringAgent';
import {
  assertSafeCollectionId,
  listCollectionItemEntriesStrict,
  listCollectionItemIds,
  loadCollectionItem,
  readCollectionItems,
  saveCollectionItem,
  saveTogether,
} from '@/utils/storage/backend';
import { isStorageError, saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { waitWhileProgressing, type ProgressWaitOutcome } from '@/utils/progressWait';
import { shortTurn } from '@/utils/shortTurn';
import {
  getCurrentWorkspace,
  runWithWorkspace,
} from '@/utils/workspace';

import {
  PersonaBusyError,
  PersonaRuntimeNotFoundError,
  PersonaRuntimeUnavailableError,
  acknowledgePersonaActivityDelivery,
  assertPersonaActivityLease,
  cancelPersonaMailboxItem,
  cancelPersonaMailboxItemWithinRuntimeLock,
  claimNextPersonaActivity,
  commitWithPersonaActivityLease,
  commitPersonaActivityMutation,
  completePersonaActivity,
  completePersonaActivityWithinRuntimeLock,
  hasWorkInLine,
  isPersonaActivityLost,
  listPendingPersonaActivityDeliveries,
  movePersonaMailboxItemWithinRuntimeLock,
  persistPersonaActivitySnapshot,
  reprioritizePersonaMailboxItemWithinRuntimeLock,
  observeYieldedPersonaActivity,
  releasePersonaActivityLease,
  rejectPersonaActivityDelivery,
  renewPersonaActivityLease,
  routePersonaMailboxItemWithinRuntimeLock,
  observeCompletedPersonaActivity,
  updatePersonaActivityReferences,
  yieldPersonaActivityForInterruption,
  yieldPersonaActivityForInterruptionWithinRuntimeLock,
  type PersonaActivityClaim,
  type CompletedPersonaActivity,
  type PersonaLeaseFence,
  type PersonaMailboxAdmissionOptions,
  type PersonaMailboxRouteDecision,
  type RoutePersonaMailboxResult,
} from './activityRuntime';
import { canonicalJson } from './behaviorRevisions';
import {
  admitMissedBehaviorMaintenanceRuns,
  learnFromEndedWork,
  reconcileBehaviorMaintenanceRuns,
} from './behaviorMaintenance';
import { recordBehaviorOutcomeSampleSafely } from './behaviorOutcome';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import {
  createPersonaActivitySnapshot,
  readPersonaActivityInstructionContext,
} from './personaActivitySnapshot';
import {
  authorizePersonaCoreAppAccess,
  isPersonaCoreAppNodeId,
  projectPersonaCoreAppsIntoFlow,
  snapshotPersonaCoreAppRefs,
} from './personaCoreApps';
import { stableEnduringAgentId } from './ids';
import { buildPersonaInstructionContext } from './personaInstructionContext';
import {
  DISPATCH_OUTPUT_MAX_CHARS,
  DispatchAdmissionSchema,
  DispatchOutcomeSchema,
  PERSONA_FLOW_DISPATCH_SCHEMA_VERSION,
  PERSONA_FLOW_DISPATCH_STATES,
  PersonaFlowDispatchRecordSchema,
  SerializableFlowRunInputSchema,
} from './personaFlowDispatchSchema';
import {
  listPersonaFlowDispatchRecordsForReconciliation,
} from './personaFlowDispatchRetention';
import { areWorkspaceWritesHeld } from '@/backend/services/workspace/workspaceMutationGate';
import { hasEnded, leaseTerm, noteLeaseAtWork } from './leaseEnd';
import { describeProposedMemory } from './memoryDeduplication';
import { getCoreMemory } from './memoryKernel';
import {
  MemoryMaintenancePlanSchema,
  MemoryMaintenanceResultSchema,
  aggregateMemoryMaintenanceResults,
  buildMemoryMaintenancePlan,
  notesForUpkeep,
  persistMemoryMaintenanceOutput,
  persistMemoryMaintenanceProposal,
  planForRecord,
  renderMemoryMaintenanceConversationMessage,
  renderMemoryMaintenancePrompt,
  type MemoryMaintenancePlan,
  type MemoryMaintenanceResult,
} from './memoryMaintenance';
import { dispatchesOfUpkeep, dispatchesWhere } from './dispatchIndex';
import { conversationOfDispatch, upkeepOfConversation } from './memoryUpkeepReading';
import { getPersonaRuntimeClock, type PersonaRuntimeTimer } from './runtimeClock';
import {
  withPersonaRuntimeLock,
  type PersonaRuntimeLock,
} from './runtimeLock';
import {
  getBehaviorRevision,
  getPersona,
  getPersonaActivity,
  getPersonaLease,
  getPersonaMailboxItem,
  getRoleVersion,
} from './store';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

const runtimeClock = getPersonaRuntimeClock();

const log = createLogger('backend/services/enduringAgents/personaDispatcher');

export {
  PERSONA_FLOW_DISPATCH_SCHEMA_VERSION,
  PERSONA_FLOW_DISPATCH_STATES,
  PersonaFlowDispatchRecordSchema,
} from './personaFlowDispatchSchema';

export const DEFAULT_PERSONA_FLOW_LEASE_TTL_MS = 30_000;
const BUSY_LOOK_AGAIN_MS = 1_000;
const TELL_BUSY_AFTER_MS = 2_000;
const MAX_ERROR_TEXT = 4_000;
const PERSONA_OUTCOME_TAG = /<persona_activity_outcome>([\s\S]{1,12000}?)<\/persona_activity_outcome>/i;
const PersonaOutcomeClaimSchema = z.object({
  resolution: z.enum(PERSONA_ACTIVITY_OUTCOME_RESOLUTIONS),
  blockerKind: z.enum(PERSONA_ACTIVITY_BLOCKER_KINDS).optional(),
  summary: z.string().trim().min(1).max(2_000).optional(),
  nextAction: z.string().trim().min(1).max(2_000).optional(),
  goalAchieved: z.boolean().optional(),
  retryAfterMs: z.number().int().nonnegative().max(604800000).optional(),
  evidenceRefs: z.array(MemorySourceRefSchema).max(24).default([]),
}).strict();

export function semanticOutcomeFromDispatch(input: {
  status: 'completed' | 'cancelled' | 'error';
  outcome?: PersonaFlowDispatchOutcome;
  activityId: string;
  decidedAt: number;
  /** Fenced native report persisted on the owning running Activity. */
  reportedOutcome?: PersonaActivityOutcome;
}): PersonaActivityOutcome {
  const fallbackResolution = input.status === 'error' ? 'failed' : 'unknown';
  const fallback = (summary: string): PersonaActivityOutcome => ({
    schemaVersion: 1,
    resolution: fallbackResolution,
    ...(input.status === 'error' ? { blockerKind: 'unknown' as const } : {}),
    summary,
    decisionSource: 'engine',
    evidenceRefs: [{ kind: 'activity', id: input.activityId }],
    decidedAt: input.decidedAt,
  });
  if (input.status === 'completed' && input.reportedOutcome) {
    const reported = PersonaActivityOutcomeSchema.safeParse(input.reportedOutcome);
    if (reported.success
      && reported.data.decisionSource === 'persona_claim'
      && reported.data.evidenceRefs.length > 0
      && reported.data.evidenceRefs.every((ref) => ref.kind === 'activity' && ref.id === input.activityId)) {
      return { ...reported.data, decidedAt: Math.max(input.decidedAt, reported.data.decidedAt) };
    }
  }
  if (input.status !== 'completed' || !input.outcome?.outputText) {
    return fallback(input.status === 'error'
      ? 'The Activity ended with an execution error.'
      : 'The Activity ended without a trusted semantic outcome claim.');
  }
  const match = PERSONA_OUTCOME_TAG.exec(input.outcome.outputText);
  if (!match) {
    return fallback('The Activity completed without a trusted semantic outcome claim.');
  }
  try {
    const claim = PersonaOutcomeClaimSchema.parse(JSON.parse(match[1]));
    if (claim.evidenceRefs.some((ref) => ref.kind !== 'activity' || ref.id !== input.activityId)) {
      return fallback('The Activity outcome claim referenced evidence outside the owning Activity.');
    }
    return PersonaActivityOutcomeSchema.parse({
      schemaVersion: 1,
      resolution: claim.resolution,
      ...(claim.blockerKind ? { blockerKind: claim.blockerKind } : {}),
      ...(claim.summary ? { summary: claim.summary } : {}),
      ...(claim.nextAction ? { nextAction: claim.nextAction } : {}),
      ...(claim.goalAchieved !== undefined ? { goalAchieved: claim.goalAchieved } : {}),
      ...(claim.retryAfterMs !== undefined ? { retryAfterMs: claim.retryAfterMs } : {}),
      decisionSource: 'persona_claim',
      evidenceRefs: claim.evidenceRefs.length > 0
        ? claim.evidenceRefs
        : [{ kind: 'activity', id: input.activityId }],
      decidedAt: input.decidedAt,
    }) as PersonaActivityOutcome;
  } catch {
    return fallback('The Activity outcome claim was malformed and was downgraded to unknown.');
  }
}

export type PersonaFlowDispatchState = (typeof PERSONA_FLOW_DISPATCH_STATES)[number];

/**
 * The only FlowRunInput fields allowed onto disk. Resolution and authority are
 * intentionally absent: flowId/modelName/flowDefinition are replaced with the
 * Activity-pinned Behavior snapshot, while emit/abortSignal/executionAuthority
 * remain process-local capabilities.
 */
export type SerializablePersonaFlowRunInput = Pick<
  FlowRunInput,
  | 'messages'
  | 'mcpAppContexts'
  | 'mcpSkillSelections'
  | 'prompt'
  | 'processNodeId'
  | 'variables'
  | 'mode'
  | 'conversationId'
  | 'runId'
  | 'title'
  | 'flujo'
  | 'requireApproval'
  | 'debug'
  | 'continueDebug'
  | 'resumeAsNewTurn'
  | 'todos'
  | 'userTurn'
  | 'parentRunId'
  | 'lane'
  | 'depth'
  | 'source'
  | 'plannedExecutionId'
  | 'plannedExecutionName'
  | 'superExclusive'
  | 'chainDepth'
  | 'onApprovalRequired'
  | 'meetingParticipant'
  | 'meetingTurn'
>;

export interface PersonaFlowDispatchAdmission {
  kind: PersonaActivityKind;
  priority: PersonaPriority;
  source: Omit<PersonaActivitySource, 'idempotencyKey'>;
  behaviorSlotKey?: string;
  relationKey?: string;
  relatedAction?: 'steer' | 'coalesce';
  summary?: string;
  notBefore?: number;
}

export interface PersonaFlowDispatchOutcome {
  status:
    | FlowRunResult['status']
    | 'steered'
    | 'coalesced';
  conversationId?: string;
  runId?: string;
  outputText?: string;
  finalAction?: string;
  personaId: string;
  activityId: string;
  behaviorRevisionId: string;
}

export interface PersonaFlowDispatchError {
  code: string;
  message: string;
  at: number;
}

export interface PersonaFlowDispatchRecord {
  schemaVersion: typeof PERSONA_FLOW_DISPATCH_SCHEMA_VERSION;
  id: string;
  workspaceId: string;
  personaId: string;
  /** SHA-256 only. Raw retry tokens never enter the private envelope. */
  idempotencyDigest: string;
  /** Detects a changed retry without persisting the caller's raw key. */
  requestHash: string;
  state: PersonaFlowDispatchState;
  admission: PersonaFlowDispatchAdmission;
  flowInput?: SerializablePersonaFlowRunInput;
  mailboxItemId?: string;
  routingDecision?: PersonaMailboxRouteDecision;
  targetActivityId?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** Frozen trusted identity/mission context for this exact Activity. */
  instructionContext?: PersonaInstructionContext;
  /** The mark of the linked machine whose call submitted this dispatch (#1894): its Flow runs as that machine's work. */
  linkedMachine?: string;
  /** Multi-user mode: the person who set up the automation that submitted this dispatch. Its Flow runs for that person. */
  startedBy?: string;
  /** Private, bounded evidence plan for a restricted maintenance Activity. */
  maintenancePlan?: MemoryMaintenancePlan;
  /** Durable, inspectable validation and persistence outcome for maintenance output. */
  maintenanceResult?: MemoryMaintenanceResult;
  /** Frozen from the first-activation Role; zero means no authored maintenance Flow. */
  memoryCandidateLimit?: number;
  waitingReason?: 'delivery' | 'approval' | 'debug' | 'running' | 'interrupted';
  /** Durable, scoped lifecycle intent. No lease, holder, or fencing data lives here. */
  cancellationRequestedAt?: number;
  cancellationReason?: string;
  /** Owner control that first requested cancellation, when applicable. */
  cancellationControlId?: string;
  /** Resume metadata makes a lost process-local preparation fail closed. */
  resumeRequestedAt?: number;
  resumeSettledAt?: number;
  resumeReason?: 'approval' | 'debug' | 'manual';
  resumeFromWaitingReason?: 'approval' | 'debug' | 'running' | 'interrupted';
  resumePreparationRequired?: boolean;
  outcome?: PersonaFlowDispatchOutcome;
  error?: PersonaFlowDispatchError;
  /** A recoverable routing/startup error; unlike `error`, it is non-terminal. */
  lastError?: PersonaFlowDispatchError;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  /** All retryable terminal projections completed; safe to omit from operational reconciliation. */
  terminalProjectionsSettledAt?: number;
  compactedAt?: number;
}

export interface SubmitPersonaFlowDispatchInput {
  /** Optional assertion for callers already carrying a workspace identity. */
  workspaceId?: string;
  personaId: string;
  idempotencyKey: string;
  kind: PersonaActivityKind;
  priority?: PersonaPriority;
  source: PersonaActivitySource;
  behaviorSlotKey?: string;
  relationKey?: string;
  relatedAction?: 'steer' | 'coalesce';
  summary?: string;
  notBefore?: number;
  flowInput: SerializablePersonaFlowRunInput;
  /** Trusted orchestration only; ordinary callers leave this absent. */
  maintenancePlan?: MemoryMaintenancePlan;
}

export interface SubmitPersonaFlowDispatchOptions {
  waitForCompletion?: boolean;
  /** Persist and route the envelope without starting execution when false. */
  startPump?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Trusted domain precondition checked under the Persona lock before persistence and admission. */
  validateAdmission?: () => Promise<void>;
}

export interface WaitForPersonaFlowDispatchOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Also return once the run rests waiting for a person or a timed pause. */
  untilAtRest?: boolean;
}

export interface PersonaFlowDispatchSubmission {
  dispatch: PersonaFlowDispatchRecord;
  decision: PersonaMailboxRouteDecision;
  /** True when this submission reused an existing durable mailbox admission. */
  duplicate?: boolean;
}

export interface PersonaFlowDispatchIdentity extends PersonaAttribution {
  workspaceId?: string;
  activityId: string;
  behaviorRevisionId: string;
  conversationId?: string;
}

export interface PersonaFlowResumeContext {
  /** A safe snapshot of dispatch attribution; it never contains a lease fence. */
  readonly dispatch: PersonaFlowDispatchRecord;
  /** Runtime-only authority suitable for guarded state persistence/tool dispatch. */
  readonly executionAuthority: FlowExecutionAuthority;
  /** Installs authority non-enumerably so persistence cannot serialize it. */
  installExecutionAuthority(state: SharedState): void;
}

export type PersonaFlowResumePreparationResult = 'resume' | 'yield' | void;

export interface ResumePersonaFlowDispatchInput extends PersonaFlowDispatchIdentity {
  reason?: 'approval' | 'debug' | 'manual';
  /** The chat goes on where it stands, in the same turn, with the talk that is saved. */
  flowInputPatch?: Omit<Partial<SerializablePersonaFlowRunInput>, 'messages' | 'resumeAsNewTurn'>;
  prepare?: (
    context: PersonaFlowResumeContext,
  ) => Promise<PersonaFlowResumePreparationResult> | PersonaFlowResumePreparationResult;
}

export interface ResumePersonaFlowDispatchOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CancelPersonaFlowDispatchInput extends PersonaFlowDispatchIdentity {
  reason?: string;
}

export interface CancelPersonaFlowDispatchByIdInput {
  personaId: string;
  dispatchId: string;
  reason?: string;
  controlId?: string;
}

export interface ReprioritizePersonaWorkItemDispatchInput {
  personaId: string;
  workItemId: string;
  priority: PersonaPriority;
}

export interface MovePersonaWorkItemDispatchInput {
  personaId: string;
  workItemId: string;
  direction: 'earlier' | 'later';
}

export interface MovePersonaWorkItemDispatchResult {
  found: boolean;
  moved: boolean;
}

export interface CancelPersonaFlowDispatchOptions extends WaitForPersonaFlowDispatchOptions {
  waitForCompletion?: boolean;
}

export class PersonaFlowDispatchConflictError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_CONFLICT' as const;

  constructor(readonly dispatchId: string) {
    super(`Persona Flow dispatch ${JSON.stringify(dispatchId)} was retried with different content.`);
    this.name = 'PersonaFlowDispatchConflictError';
  }
}

export class PersonaFlowDispatchCorruptionError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_CORRUPT' as const;

  constructor(readonly dispatchId: string, message: string) {
    super(message);
    this.name = 'PersonaFlowDispatchCorruptionError';
  }
}

export class PersonaFlowDispatchTimeoutError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_TIMEOUT' as const;

  constructor(readonly dispatchId: string) {
    super(`Timed out waiting for Persona Flow dispatch ${JSON.stringify(dispatchId)}.`);
    this.name = 'PersonaFlowDispatchTimeoutError';
  }
}

export class PersonaFlowDispatcherQuiescedError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCHER_QUIESCED' as const;

  constructor(readonly personaId: string) {
    super(`Persona Flow dispatcher for ${JSON.stringify(personaId)} is quiesced.`);
    this.name = 'PersonaFlowDispatcherQuiescedError';
  }
}

export class PersonaFlowDispatchNotFoundError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_NOT_FOUND' as const;

  constructor(readonly identity: PersonaFlowDispatchIdentity) {
    super('No owning Persona Flow dispatch matches the persisted conversation attribution.');
    this.name = 'PersonaFlowDispatchNotFoundError';
  }
}

export class PersonaFlowDispatchIdNotFoundError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_NOT_FOUND' as const;

  constructor(
    readonly personaId: string,
    readonly dispatchId: string,
  ) {
    super('No matching Persona work run was found.');
    this.name = 'PersonaFlowDispatchIdNotFoundError';
  }
}

export class PersonaFlowDispatchAttributionError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_ATTRIBUTION_MISMATCH' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PersonaFlowDispatchAttributionError';
  }
}

export class PersonaFlowDispatchStateError extends Error {
  readonly code = 'PERSONA_FLOW_DISPATCH_INVALID_STATE' as const;

  constructor(readonly dispatchId: string, readonly state: PersonaFlowDispatchState) {
    super(`Persona Flow dispatch ${JSON.stringify(dispatchId)} cannot be resumed from ${state}.`);
    this.name = 'PersonaFlowDispatchStateError';
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Compute the durable admission identity before reserving a goal round. */
export function personaFlowDispatchId(
  personaId: string,
  idempotencyKey: string,
  workspaceId = getCurrentWorkspace(),
): string {
  EnduringAgentIdSchema.parse(personaId);
  const rawKey = idempotencyKey.trim();
  if (!rawKey || rawKey.length > 512) throw new TypeError('idempotencyKey must contain 1-512 characters.');
  return stableEnduringAgentId('dispatch', {
    purpose: 'persona-flow-dispatch-v1',
    workspaceId,
    personaId,
    idempotencyDigest: sha256(rawKey),
  });
}

function assertInstructionContextMatchesClaim(
  record: PersonaFlowDispatchRecord,
  claim: PersonaActivityClaim,
  revision: BehaviorRevision,
): PersonaInstructionContext {
  const context = PersonaInstructionContextSchema.parse(record.instructionContext);
  if (
    context.personaId !== record.personaId
    || context.personaId !== claim.activity.personaId
    || context.activityId !== claim.activity.id
    || context.behaviorRevisionId !== revision.id
    || context.behaviorContentHash !== revision.contentHash
    || context.behaviorSlotKey !== revision.slotKey
    || context.rootFlowId !== revision.flowSnapshot.id
  ) {
    throw new PersonaFlowDispatchCorruptionError(
      record.id,
      'Frozen Persona instruction context does not match the claimed Activity and Behavior revision.',
    );
  }
  return context;
}

function assertActivityInstructionContextMatchesClaim(
  record: PersonaFlowDispatchRecord,
  claim: PersonaActivityClaim,
  revision: BehaviorRevision,
): PersonaInstructionContext {
  try {
    const context = readPersonaActivityInstructionContext(claim.activity, revision);
    if (!context) throw new Error('Activity has no immutable instruction context.');
    return context;
  } catch (error) {
    throw new PersonaFlowDispatchCorruptionError(
      record.id,
      error instanceof Error ? error.message : 'Activity Core snapshot is invalid.',
    );
  }
}

function cloneSerializableFlowInput(value: unknown): SerializablePersonaFlowRunInput {
  const parsed = SerializableFlowRunInputSchema.parse(value);
  // Parsing validates JSON. A JSON round-trip also removes any exotic object
  // identity before data crosses the durable boundary.
  return JSON.parse(JSON.stringify(parsed)) as SerializablePersonaFlowRunInput;
}

function sanitizeText(value: unknown, maxLength: number, fallback: string): string {
  const text = typeof value === 'string'
    ? value
    : value instanceof Error
      ? value.message
      : String(value ?? fallback);
  const cleaned = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  return (cleaned || fallback).slice(0, maxLength);
}

function dispatchError(code: string, error: unknown, fallback: string): PersonaFlowDispatchError {
  return {
    code,
    message: sanitizeText(error, MAX_ERROR_TEXT, fallback),
    at: runtimeClock.now(),
  };
}

function leaseLostDispatchError(): PersonaFlowDispatchError {
  return {
    code: 'LEASE_LOST',
    // Never persist the runtime error: it can contain an opaque lease id.
    message: 'Persona execution authority was lost; uncertain work was not replayed.',
    at: runtimeClock.now(),
  };
}

export function isTerminalDispatch(state: PersonaFlowDispatchState): boolean {
  return state === 'completed' || state === 'error' || state === 'cancelled';
}

function fenceForClaim(claim: PersonaActivityClaim): PersonaLeaseFence {
  return {
    workspaceId: claim.lease.workspaceId,
    personaId: claim.lease.personaId,
    activityId: claim.activity.id,
    leaseId: claim.lease.id,
    holderId: claim.lease.holderId,
    fencingToken: claim.lease.fencingToken,
  };
}

function normalizeAdmission(input: SubmitPersonaFlowDispatchInput): PersonaFlowDispatchAdmission {
  return DispatchAdmissionSchema.parse({
    kind: input.kind,
    priority: input.priority ?? 'normal',
    source: {
      kind: input.source.kind,
      ...(input.source.sourceId !== undefined ? { sourceId: input.source.sourceId } : {}),
    },
    ...(input.behaviorSlotKey !== undefined ? { behaviorSlotKey: input.behaviorSlotKey } : {}),
    ...(input.relationKey !== undefined ? { relationKey: input.relationKey } : {}),
    ...(input.relatedAction !== undefined ? { relatedAction: input.relatedAction } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.notBefore !== undefined ? { notBefore: input.notBefore } : {}),
  }) as PersonaFlowDispatchAdmission;
}

function requestHash(
  workspaceId: string,
  personaId: string,
  admission: PersonaFlowDispatchAdmission,
  flowInput: SerializablePersonaFlowRunInput,
  maintenancePlan?: MemoryMaintenancePlan,
): string {
  return sha256(canonicalJson({
    workspaceId,
    personaId,
    admission,
    flowInput,
    maintenancePlan: maintenancePlan ?? null,
  }));
}

function parseDispatchRecord(id: string, value: unknown, workspaceId: string): PersonaFlowDispatchRecord {
  const parsed = PersonaFlowDispatchRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new PersonaFlowDispatchCorruptionError(
      id,
      `Persona Flow dispatch ${JSON.stringify(id)} failed strict version/schema validation.`,
    );
  }
  if (parsed.data.id !== id || parsed.data.workspaceId !== workspaceId) {
    throw new PersonaFlowDispatchCorruptionError(
      id,
      `Persona Flow dispatch ${JSON.stringify(id)} has mismatched storage identity or workspace.`,
    );
  }
  return parsed.data as PersonaFlowDispatchRecord;
}

async function loadDispatchRecord(
  workspaceId: string,
  id: string,
): Promise<PersonaFlowDispatchRecord | null> {
  assertSafeCollectionId(id);
  return runWithWorkspace(workspaceId, async () => {
    const value = await loadCollectionItem<unknown | null>(
      ENDURING_AGENT_COLLECTIONS.flowDispatches,
      id,
      null,
    );
    return value === null ? null : parseDispatchRecord(id, value, workspaceId);
  });
}

async function listDispatchRecords(
  workspaceId: string,
  concerns: () => Promise<(id: string) => boolean>,
  leaveOutUnreadable = false,
): Promise<PersonaFlowDispatchRecord[]> {
  return runWithWorkspace(workspaceId, async () => {
    const collection = ENDURING_AGENT_COLLECTIONS.flowDispatches;
    const isWanted = await concerns();
    const entries = leaveOutUnreadable
      ? readCollectionItems<unknown>(collection, await listCollectionItemIds(collection, isWanted))
      : await listCollectionItemEntriesStrict<unknown>(collection, isWanted);
    const records: PersonaFlowDispatchRecord[] = [];
    for await (const { id, item } of entries) {
      await shortTurn();
      try {
        records.push(parseDispatchRecord(id, item, workspaceId));
      } catch (error) {
        if (!leaveOutUnreadable) throw error;
        log.warn('Left out work of an agent with memory that cannot be read', { dispatchId: id, error });
      }
    }
    return records.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
  });
}

export interface PersonaFlowDispatcherDependencies {
  routePersonaMailboxItemWithinRuntimeLock: (
    value: unknown,
    lock: PersonaRuntimeLock,
    options: PersonaMailboxAdmissionOptions,
  ) => Promise<RoutePersonaMailboxResult>;
  claimNextPersonaActivity: (value: unknown) => Promise<PersonaActivityClaim | null>;
  assertPersonaActivityLease: (value: unknown) => Promise<PersonaLease>;
  commitWithPersonaActivityLease: <T>(value: unknown, task: () => Promise<T>) => Promise<T>;
  renewPersonaActivityLease: (value: unknown) => Promise<PersonaLease>;
  releasePersonaActivityLease: (value: unknown) => Promise<PersonaLease>;
  completePersonaActivity: (value: unknown) => Promise<CompletedPersonaActivity>;
  completePersonaActivityWithinRuntimeLock: (
    value: unknown,
    lock: PersonaRuntimeLock,
  ) => Promise<CompletedPersonaActivity>;
  observeCompletedPersonaActivity: (result: CompletedPersonaActivity) => Promise<void>;
  synchronizeAssignedWorkItemFromActivity: (activity: PersonaActivity) => Promise<unknown>;
  synchronizeAssignedWorkItemFromActivityWithinRuntimeLock: (
    activity: PersonaActivity,
    lock: PersonaRuntimeLock,
  ) => Promise<unknown>;
  updatePersonaActivityReferences: (value: unknown, lock?: PersonaRuntimeLock) => Promise<PersonaActivity>;
  persistPersonaActivitySnapshot: (value: unknown, lock?: PersonaRuntimeLock) => Promise<PersonaActivity>;
  listPendingPersonaActivityDeliveries: (value: unknown) => Promise<PersonaMailboxItem[]>;
  acknowledgePersonaActivityDelivery: (value: unknown) => Promise<PersonaMailboxItem>;
  rejectPersonaActivityDelivery: (value: unknown) => Promise<PersonaMailboxItem>;
  cancelPersonaMailboxItem: (value: unknown) => Promise<PersonaMailboxItem>;
  cancelPersonaMailboxItemWithinRuntimeLock: typeof cancelPersonaMailboxItemWithinRuntimeLock;
  reprioritizePersonaMailboxItemWithinRuntimeLock:
    typeof reprioritizePersonaMailboxItemWithinRuntimeLock;
  movePersonaMailboxItemWithinRuntimeLock:
    typeof movePersonaMailboxItemWithinRuntimeLock;
  yieldPersonaActivityForInterruption: (value: unknown) => Promise<PersonaLease>;
  yieldPersonaActivityForInterruptionWithinRuntimeLock: (
    value: unknown,
    lock: PersonaRuntimeLock,
  ) => Promise<PersonaLease>;
  observeYieldedPersonaActivity: (value: unknown) => Promise<void>;
  getPersona: (id: string) => Promise<Persona | null>;
  getRoleVersion: (id: string) => Promise<RoleVersion | null>;
  getBehaviorRevision: (id: string) => Promise<BehaviorRevision | null>;
  getPersonaActivity: (personaId: string, id: string) => Promise<PersonaActivity | null>;
  getPersonaMailboxItem: (personaId: string, id: string) => Promise<PersonaMailboxItem | null>;
  getCoreMemory: (personaId: string) => Promise<MemoryItem[]>;
  snapshotPersonaCoreAppRefs: typeof snapshotPersonaCoreAppRefs;
  projectPersonaCoreAppsIntoFlow: typeof projectPersonaCoreAppsIntoFlow;
  readConversationLog: typeof readConversationLog;
  runFlow: (input: FlowRunInput) => Promise<FlowRunResult>;
}

const DEFAULT_DEPENDENCIES: PersonaFlowDispatcherDependencies = {
  routePersonaMailboxItemWithinRuntimeLock,
  claimNextPersonaActivity,
  assertPersonaActivityLease,
  commitWithPersonaActivityLease,
  renewPersonaActivityLease,
  releasePersonaActivityLease,
  completePersonaActivity,
  completePersonaActivityWithinRuntimeLock,
  observeCompletedPersonaActivity,
  synchronizeAssignedWorkItemFromActivity: async (activity) => {
    const { synchronizeAssignedWorkItemFromActivity } = await import('./workItems');
    return synchronizeAssignedWorkItemFromActivity(activity);
  },
  synchronizeAssignedWorkItemFromActivityWithinRuntimeLock: async (activity, lock) => {
    const { synchronizeAssignedWorkItemFromActivityWithinRuntimeLock } = await import('./workItems');
    return synchronizeAssignedWorkItemFromActivityWithinRuntimeLock(activity, lock);
  },
  updatePersonaActivityReferences,
  persistPersonaActivitySnapshot,
  listPendingPersonaActivityDeliveries,
  acknowledgePersonaActivityDelivery,
  rejectPersonaActivityDelivery,
  cancelPersonaMailboxItem,
  cancelPersonaMailboxItemWithinRuntimeLock,
  reprioritizePersonaMailboxItemWithinRuntimeLock,
  movePersonaMailboxItemWithinRuntimeLock,
  yieldPersonaActivityForInterruption,
  yieldPersonaActivityForInterruptionWithinRuntimeLock,
  observeYieldedPersonaActivity,
  getPersona,
  getRoleVersion,
  getBehaviorRevision,
  getPersonaActivity,
  getPersonaMailboxItem,
  getCoreMemory,
  snapshotPersonaCoreAppRefs,
  projectPersonaCoreAppsIntoFlow,
  readConversationLog,
  runFlow,
};

export interface PersonaFlowDispatcherOptions {
  workspaceId?: string;
  leaseTtlMs?: number;
  heartbeatIntervalMs?: number;
  dependencies?: Partial<PersonaFlowDispatcherDependencies>;
  /** What the other dispatchers of this workspace in this process are at. Without it this one is alone. */
  work?: PersonasAtWork;
}

interface PumpControl {
  promise: Promise<void>;
  rerunRequested: boolean;
  cancelRequested: boolean;
  activeAbort?: AbortController;
  activeDispatchId?: string;
}

interface HeartbeatControl {
  stop: () => Promise<void>;
  lost: () => boolean;
  interrupted: () => boolean;
  cancelled: () => boolean;
  /** Its work is over, so that others may take the lease once it has run out. */
  end: () => Promise<void>;
}

interface PendingResumePreparation {
  requestedAt: number;
  prepare?: ResumePersonaFlowDispatchInput['prepare'];
  /** The work that goes on is part of what resumed it, which holds the lock of its chat, no matter which pump gets it. */
  withRightsOfCaller: <T>(run: () => T) => T;
  failure?: unknown;
}

interface BusyChatNotice {
  readonly personaId: string;
  readonly conversationId: string;
  readonly activityId?: string;
  readonly queuedAt: number;
  timer?: PersonaRuntimeTimer;
  told: boolean;
}

/** What the agents of a workspace are at in this process, so that whoever stops or wakes one reaches its work. */
export interface PersonasAtWork {
  readonly pumps: Map<string, PumpControl>;
  readonly wakeTimers: Map<string, { at: number; timer: PersonaRuntimeTimer }>;
  readonly upkeepPauses: Map<string, number>;
  readonly quiescedPersonas: Set<string>;
  readonly waiters: Map<string, Set<() => void>>;
  readonly commitsUnderWay: Map<string, number>;
  readonly deliveryChains: Map<string, Promise<void>>;
  readonly resumePreparations: Map<string, PendingResumePreparation>;
  readonly busyNotices?: Map<string, BusyChatNotice>;
}

export const nobodyAtWork = (): PersonasAtWork => ({
  pumps: new Map(),
  wakeTimers: new Map(),
  upkeepPauses: new Map(),
  quiescedPersonas: new Set(),
  waiters: new Map(),
  commitsUnderWay: new Map(),
  deliveryChains: new Map(),
  resumePreparations: new Map(),
  busyNotices: new Map(),
});

interface TerminalDispatchRequest {
  status: 'completed' | 'cancelled' | 'error';
  outcome?: PersonaFlowDispatchOutcome;
  maintenanceResult?: MemoryMaintenanceResult;
  error?: PersonaFlowDispatchError;
}

function isMemoryMaintenanceCommitNode(node: Flow['nodes'][number]): boolean {
  if (node.type !== 'static') return false;
  const entries = node.data.properties?.entries;
  return Array.isArray(entries) && entries.some((entry) => (
    entry
    && typeof entry === 'object'
    && entry.kind === 'toolCall'
    && entry.executionMode === 'real'
    && entry.serverName === PERSONA_MEMORY_GATEWAY_SERVER
    && entry.toolName === PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL
  ));
}

/**
 * Apply the platform-owned maintenance boundary to any frozen replacement Flow.
 * The model receives only the proposal-oriented `remember` tool. Legacy
 * captured-output/static-commit nodes are removed in-memory; immutable authored
 * snapshots are never rewritten, and `inCopy` carries theirs for the check of the run.
 */
export function restrictedMaintenanceFlow(source: Flow): Flow {
  const flow = structuredClone(source);
  for (const node of flow.nodes) {
    if (node.type !== 'process') continue;
    const data = node.data as typeof node.data & {
      properties?: Record<string, unknown> & {
        personaTools?: unknown;
        captureVariable?: unknown;
      };
    };
    data.properties = {
      ...(data.properties ?? {}),
      personaTools: ['remember'],
    };
    delete data.properties.captureVariable;
  }

  const legacyCommitNodes = flow.nodes.filter(isMemoryMaintenanceCommitNode);
  for (const commitNode of legacyCommitNodes) {
    const outgoing = flow.edges.find((edge) => edge.source === commitNode.id);
    const fallbackFinish = flow.nodes.find((node) => node.type === 'finish');
    const targetId = outgoing?.target ?? fallbackFinish?.id;
    if (targetId) {
      for (const incoming of flow.edges.filter((edge) => edge.target === commitNode.id)) {
        incoming.target = targetId;
        incoming.targetHandle = outgoing?.targetHandle ?? 'finish-top';
      }
    }
    flow.edges = flow.edges.filter((edge) => edge.source !== commitNode.id);
  }
  flow.nodes = flow.nodes.filter((node) => !isMemoryMaintenanceCommitNode(node));
  flow.inCopy = structuredClone({ nodes: source.nodes, edges: source.edges });
  return flow;
}

interface RunningDispatchTransition {
  record: PersonaFlowDispatchRecord;
  entered: boolean;
}

export class PersonaFlowDispatcher {
  readonly workspaceId: string;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly dependencies: PersonaFlowDispatcherDependencies;
  private readonly work: PersonasAtWork;

  constructor(options: PersonaFlowDispatcherOptions = {}) {
    this.workspaceId = options.workspaceId ?? getCurrentWorkspace();
    if (!this.workspaceId.trim()) throw new TypeError('workspaceId must not be empty.');
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_PERSONA_FLOW_LEASE_TTL_MS;
    if (!Number.isInteger(this.leaseTtlMs) || this.leaseTtlMs < 1_000) {
      throw new TypeError('leaseTtlMs must be an integer of at least 1000ms.');
    }
    const requestedHeartbeat = options.heartbeatIntervalMs ?? Math.floor(this.leaseTtlMs / 3);
    this.heartbeatIntervalMs = Math.max(
      1,
      Math.min(requestedHeartbeat, 5_000, this.leaseTtlMs - 1),
    );
    this.dependencies = { ...DEFAULT_DEPENDENCIES, ...options.dependencies };
    this.work = options.work ?? nobodyAtWork();
  }

  private inWorkspace<T>(task: () => T): T {
    return runWithWorkspace(this.workspaceId, task);
  }

  private notify(dispatchId: string): void {
    const listeners = this.work.waiters.get(dispatchId);
    if (!listeners) return;
    this.work.waiters.delete(dispatchId);
    for (const listener of listeners) listener();
  }

  private busyNotices(): Map<string, BusyChatNotice> {
    const work = this.work as { busyNotices?: Map<string, BusyChatNotice> };
    return work.busyNotices ??= new Map();
  }

  private armBusyTimer(dispatchId: string, notice: BusyChatNotice): void {
    if (notice.told || notice.timer || this.work.quiescedPersonas.has(notice.personaId)) return;
    const delay = Math.max(1, notice.queuedAt + TELL_BUSY_AFTER_MS - runtimeClock.now());
    const timer = runtimeClock.setTimer(() => {
      void this.tellIfBusy(dispatchId).catch((error) => {
        log.warn('Could not tell a waiting chat that its agent is busy elsewhere', { dispatchId, error });
      });
    }, delay);
    timer.unref();
    notice.timer = timer;
  }

  private armPersonaBusyNotices(personaId: string, activeDispatchId?: string): void {
    for (const [dispatchId, notice] of this.busyNotices()) {
      if (notice.personaId === personaId && dispatchId !== activeDispatchId) {
        this.armBusyTimer(dispatchId, notice);
      }
    }
  }

  private clearBusyNotice(dispatchId: string, takeBack: boolean): void {
    const notices = this.busyNotices();
    const notice = notices.get(dispatchId);
    if (!notice) return;
    notice.timer?.clear();
    notice.timer = undefined;
    if (!takeBack) return;
    notices.delete(dispatchId);
    if (!notice.told) return;
    const stillTold = [...notices.values()].some(
      (other) => other.told && other.conversationId === notice.conversationId,
    );
    if (stillTold) return;
    this.inWorkspace(() => {
      if (chatRunOf(notice.conversationId)?.waitsFor === 'busy') {
        executionEventBus.emit(notice.conversationId, { type: 'run:held', over: true });
      }
    });
  }

  private takeBackPersonaBusyNotices(personaId: string, clearUntold = false): void {
    for (const [dispatchId, notice] of [...this.busyNotices()]) {
      if (notice.personaId === personaId && (clearUntold || notice.told)) {
        this.clearBusyNotice(dispatchId, true);
      }
    }
  }

  private noteBusyState(record: PersonaFlowDispatchRecord): void {
    if (record.cancellationRequestedAt !== undefined || isTerminalDispatch(record.state) || record.state === 'waiting') {
      this.clearBusyNotice(record.id, true);
      return;
    }
    if (record.state === 'running') {
      this.clearBusyNotice(record.id, false);
      return;
    }
    const conversationId = record.flowInput?.conversationId;
    if (!conversationId || record.flowInput?.mode === 'ephemeral' || record.admission.kind === 'maintenance') return;
    const notices = this.busyNotices();
    let notice = notices.get(record.id);
    if (!notice) {
      notice = {
        personaId: record.personaId,
        conversationId,
        ...(record.activityId ? { activityId: record.activityId } : {}),
        queuedAt: runtimeClock.now(),
        told: false,
      };
      notices.set(record.id, notice);
    }
    this.armBusyTimer(record.id, notice);
  }

  private async isPersonaAtOtherWork(record: PersonaFlowDispatchRecord, conversationId: string): Promise<boolean> {
    const activeId = this.work.pumps.get(record.personaId)?.activeDispatchId;
    if (activeId !== undefined) {
      if (activeId === record.id) return false;
      const active = await this.get(activeId);
      return active !== null && active.flowInput?.conversationId !== conversationId;
    }
    return this.inWorkspace(async () => {
      const lease = await getPersonaLease(record.personaId);
      if (lease?.status !== 'active' || lease.activityId === record.activityId || await hasEnded(lease)) {
        return false;
      }
      const activity = await this.dependencies.getPersonaActivity(record.personaId, lease.activityId);
      return activity !== null && activity.conversationId !== conversationId;
    });
  }

  private async hasVisibleWaitingChat(conversationId: string): Promise<boolean> {
    if (isConversationDeleted(conversationId)) return false;
    const chat = getConversationStates().get(conversationId) ?? await loadConversationStateReadOnly(conversationId);
    if (!chat || chat.ephemeral) return false;
    return !isWaitingForPerson(chat) && !(chat.status === 'awaiting_tool_approval' && Boolean(chat.pendingToolCalls?.length));
  }

  private async tellIfBusy(dispatchId: string): Promise<void> {
    const notice = this.busyNotices().get(dispatchId);
    if (!notice || notice.told) return;
    notice.timer = undefined;
    const record = await this.get(dispatchId);
    if (
      !record
      || record.state !== 'queued'
      || record.cancellationRequestedAt !== undefined
      || (!record.mailboxItemId && !record.activityId)
      || this.work.quiescedPersonas.has(record.personaId)
    ) {
      this.clearBusyNotice(dispatchId, true);
      return;
    }
    const conversationId = record.flowInput?.conversationId;
    if (!conversationId || record.flowInput?.mode === 'ephemeral' || record.admission.kind === 'maintenance') {
      this.clearBusyNotice(dispatchId, true);
      return;
    }
    const persona = await this.inWorkspace(() => this.dependencies.getPersona(record.personaId));
    if (
      !persona
      || persona.lifecycleState === 'disabled'
      || persona.lifecycleState === 'sleeping'
      || persona.lifecycleState === 'error'
    ) {
      return;
    }
    if (!await this.isPersonaAtOtherWork(record, conversationId)) return;
    if (!await this.inWorkspace(() => this.hasVisibleWaitingChat(conversationId))) return;
    const latest = await this.get(dispatchId);
    if (
      this.busyNotices().get(dispatchId) !== notice
      || notice.told
      || !latest
      || latest.state !== 'queued'
      || latest.cancellationRequestedAt !== undefined
      || this.work.pumps.get(record.personaId)?.activeDispatchId === dispatchId
    ) {
      return;
    }
    this.inWorkspace(() => {
      if (isConversationExecutionLocked(conversationId)) return;
      notice.told = true;
      executionEventBus.emit(conversationId, {
        type: 'run:held',
        waitsFor: 'busy',
        agent: persona.name,
      });
    });
  }

  private async save(record: PersonaFlowDispatchRecord): Promise<PersonaFlowDispatchRecord> {
    const parsed = PersonaFlowDispatchRecordSchema.parse(record) as PersonaFlowDispatchRecord;
    await this.inWorkspace(() => saveCollectionItem(
      ENDURING_AGENT_COLLECTIONS.flowDispatches,
      parsed.id,
      parsed,
    ));
    this.noteBusyState(parsed);
    this.notify(parsed.id);
    return parsed;
  }

  /**
   * Serialize every transition into `running` with scoped cancellation. The
   * abort controller is installed before the Persona lock is released so a
   * cancellation that wins the next lock acquisition can always interrupt the
   * active execution. Activity-runtime mutation deliberately stays outside
   * this helper: its completion primitive shares the same Persona lock.
   * What `prepare` saves is saved in one go with the transition.
   */
  private async enterRunning(
    record: PersonaFlowDispatchRecord,
    transition: (latest: PersonaFlowDispatchRecord) => PersonaFlowDispatchRecord,
    activation?: { control: PumpControl; abortController: AbortController },
    prepare?: (lock: PersonaRuntimeLock) => Promise<void>,
  ): Promise<RunningDispatchTransition> {
    return this.inWorkspace(() => withPersonaRuntimeLock(record.personaId, async (lock) => {
      const entered = await saveTogether(async () => {
        await prepare?.(lock);
        const latest = (await this.get(record.id)) ?? record;
        if (isTerminalDispatch(latest.state) || latest.cancellationRequestedAt) {
          return { record: latest, entered: false };
        }
        try {
          await this.assertGoalDispatchCurrent(latest, true);
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'PERSONA_GOAL_NOT_CURRENT') throw error;
          const now = Math.max(runtimeClock.now(), latest.updatedAt + 1);
          return { record: await this.save({ ...latest,
            cancellationRequestedAt: now,
            cancellationReason: 'The ongoing goal no longer authorizes this round.',
            updatedAt: now,
          }), entered: false };
        }
        return { record: await this.save(transition(latest)), entered: true };
      });
      if (activation && entered.entered) {
        activation.control.activeAbort = activation.abortController;
        activation.control.activeDispatchId = entered.record.id;
        this.armPersonaBusyNotices(record.personaId, entered.record.id);
      }
      return entered;
    }));
  }

  async get(dispatchId: string): Promise<PersonaFlowDispatchRecord | null> {
    return loadDispatchRecord(this.workspaceId, dispatchId);
  }

  /** `isWanted` leaves out dispatches unopened, so what comes back may still hold others than the wanted ones. */
  async list(
    personaId?: string,
    isWanted: Parameters<typeof dispatchesWhere>[0] = () => true,
    { leaveOutUnreadable, ...options }: { atOnce?: boolean; leaveOutUnreadable?: boolean } = {},
  ): Promise<PersonaFlowDispatchRecord[]> {
    if (personaId !== undefined) EnduringAgentIdSchema.parse(personaId);
    const records = await listDispatchRecords(this.workspaceId, () => dispatchesWhere(
      (facts) => (personaId === undefined || facts.personaId === personaId) && isWanted(facts), options,
    ), leaveOutUnreadable);
    return personaId === undefined
      ? records
      : records.filter((record) => record.personaId === personaId);
  }

  private validateIdentity(identity: PersonaFlowDispatchIdentity): void {
    EnduringAgentIdSchema.parse(identity.personaId);
    EnduringAgentIdSchema.parse(identity.activityId);
    EnduringAgentIdSchema.parse(identity.behaviorRevisionId);
    if (identity.conversationId !== undefined) EnduringAgentIdSchema.parse(identity.conversationId);
    if (identity.workspaceId !== undefined && identity.workspaceId !== this.workspaceId) {
      throw new PersonaFlowDispatchAttributionError(
        `Persona lifecycle workspace ${JSON.stringify(identity.workspaceId)} does not match the active workspace.`,
      );
    }
  }

  private async findOwningDispatch(
    identity: PersonaFlowDispatchIdentity,
  ): Promise<PersonaFlowDispatchRecord> {
    this.validateIdentity(identity);
    const candidates = (await this.list(identity.personaId, ({ activityId = identity.activityId }) => activityId === identity.activityId)).filter((record) => (
      record.activityId === identity.activityId
      // Steered/coalesced envelopes reference somebody else's Activity and are
      // deliveries, never owners of that conversation lifecycle.
      && record.routingDecision !== 'steered'
      && record.routingDecision !== 'coalesced'
    ));
    if (candidates.length !== 1) throw new PersonaFlowDispatchNotFoundError(identity);
    const record = candidates[0];
    if (record.behaviorRevisionId !== identity.behaviorRevisionId) {
      throw new PersonaFlowDispatchAttributionError(
        'Persisted conversation Behavior revision does not match its owning dispatch.',
      );
    }
    const dispatchConversationId = record.flowInput?.conversationId ?? record.outcome?.conversationId;
    if (
      identity.conversationId !== undefined
      && dispatchConversationId !== identity.conversationId
    ) {
      throw new PersonaFlowDispatchAttributionError(
        'Persisted conversation id does not match its owning dispatch.',
      );
    }
    return record;
  }

  async findByAttribution(
    identity: PersonaFlowDispatchIdentity,
  ): Promise<PersonaFlowDispatchRecord> {
    return this.reconcileRecord(await this.findOwningDispatch(identity));
  }

  private async awaitPump(
    dispatchId: string,
    promise: Promise<void>,
    options: ResumePersonaFlowDispatchOptions,
  ): Promise<void> {
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0)) {
      throw new TypeError('timeoutMs must be a non-negative finite number.');
    }
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error('Persona resume wait aborted.');
    }
    if (options.timeoutMs === undefined && !options.signal) {
      await promise;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: PersonaRuntimeTimer | undefined;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        if (timer) timer.clear();
        options.signal?.removeEventListener('abort', abort);
        if (error !== undefined) reject(error);
        else resolve();
      };
      const abort = () => finish(options.signal?.reason ?? new Error('Persona resume wait aborted.'));
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.timeoutMs !== undefined) {
        timer = runtimeClock.setTimer(
          () => finish(new PersonaFlowDispatchTimeoutError(dispatchId)),
          options.timeoutMs,
        );
        timer.unref();
      }
      promise.then(() => finish(), finish);
    });
  }

  async resume(
    input: ResumePersonaFlowDispatchInput,
    options: ResumePersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    const existing = await this.reconcileRecord(await this.findOwningDispatch(input));
    if (isTerminalDispatch(existing.state)) {
      throw new PersonaFlowDispatchStateError(existing.id, existing.state);
    }
    const preparation: PendingResumePreparation = {
      requestedAt: 0,
      prepare: input.prepare,
      withRightsOfCaller: AsyncLocalStorage.snapshot(),
    };
    const queue = () => this.inWorkspace(() => withPersonaRuntimeLock(
      input.personaId,
      async () => {
        const current = await this.get(existing.id);
        if (!current) throw new PersonaFlowDispatchNotFoundError(input);
        if (isTerminalDispatch(current.state) || current.state !== 'waiting') {
          throw new PersonaFlowDispatchStateError(current.id, current.state);
        }
        if (!current.flowInput) {
          throw new PersonaFlowDispatchCorruptionError(current.id, 'Dispatch has no resumable Flow input.');
        }
        const requestedAt = Math.max(runtimeClock.now(), current.updatedAt + 1);
        const flowInput = cloneSerializableFlowInput({
          ...current.flowInput,
          ...(input.flowInputPatch && { ...input.flowInputPatch, messages: [], resumeAsNewTurn: false }),
          // The owning conversation is immutable across lifecycle resumes.
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        });
        preparation.requestedAt = requestedAt;
        this.work.resumePreparations.set(current.id, preparation);
        return this.save({
          ...current,
          state: 'queued',
          waitingReason: undefined,
          flowInput,
          resumeRequestedAt: requestedAt,
          resumeSettledAt: undefined,
          resumeReason: input.reason ?? 'manual',
          resumeFromWaitingReason: current.waitingReason === 'delivery'
            ? 'running'
            : current.waitingReason,
          resumePreparationRequired: Boolean(input.prepare),
          lastError: undefined,
          updatedAt: requestedAt,
        });
      },
    ));
    try {
      const queued = await queue();
      await this.awaitPump(queued.id, this.untilItRests(queued.id, this.pump(queued.personaId)), options);
      if (preparation.failure !== undefined) throw preparation.failure;
      const result = await this.get(queued.id);
      if (!result) throw new PersonaFlowDispatchNotFoundError(input);
      return result;
    } finally {
      if (this.work.resumePreparations.get(existing.id) === preparation) {
        this.work.resumePreparations.delete(existing.id);
      }
    }
  }

  /**
   * Ends cancelled work nobody is on: it waits for its turn, for an approval or for a Persona that is turned off.
   * What an Activity runs right now stays as it is; the pump that runs it ends it.
   */
  private async endUnclaimedWithinRuntimeLock(
    record: PersonaFlowDispatchRecord,
    lock: PersonaRuntimeLock,
  ): Promise<PersonaFlowDispatchRecord> {
    const activity = record.activityId
      ? await this.dependencies.getPersonaActivity(record.personaId, record.activityId)
      : null;
    if (activity && activity.status !== 'waiting') return record;
    if (record.mailboxItemId && !await this.dependencies.cancelPersonaMailboxItemWithinRuntimeLock({
      personaId: record.personaId, mailboxItemId: record.mailboxItemId,
    }, lock)) return record;
    const now = Math.max(runtimeClock.now(), record.updatedAt);
    return this.save({
      ...record,
      state: 'cancelled',
      waitingReason: undefined,
      error: undefined,
      lastError: undefined,
      updatedAt: now,
      completedAt: now,
    });
  }

  private requestCancellation(
    existing: PersonaFlowDispatchRecord,
    reason: string | undefined,
    controlId?: string,
  ): Promise<PersonaFlowDispatchRecord> {
    return this.inWorkspace(() => withPersonaRuntimeLock(
      existing.personaId,
      async (lock) => {
        const current = await this.get(existing.id);
        if (!current) {
          throw new PersonaFlowDispatchIdNotFoundError(existing.personaId, existing.id);
        }
        if (isTerminalDispatch(current.state)) return current;
        const cancellationAlreadyRequested = current.cancellationRequestedAt !== undefined;
        const requestedAt = current.cancellationRequestedAt
          ?? Math.max(runtimeClock.now(), current.updatedAt + 1);
        return this.endUnclaimedWithinRuntimeLock(await this.save({
          ...current,
          ...(current.state === 'waiting'
            ? { state: 'queued' as const, waitingReason: undefined }
            : {}),
          cancellationRequestedAt: requestedAt,
          cancellationReason: cancellationAlreadyRequested
            ? current.cancellationReason
            : sanitizeText(reason, 512, 'Execution was cancelled by the user.'),
          cancellationControlId: cancellationAlreadyRequested
            ? current.cancellationControlId
            : controlId,
          resumePreparationRequired: false,
          resumeSettledAt: requestedAt,
          lastError: undefined,
          updatedAt: Math.max(runtimeClock.now(), current.updatedAt, requestedAt),
        }), lock);
      },
    ));
  }

  private async cancelExisting(
    existing: PersonaFlowDispatchRecord,
    reason: string | undefined,
    controlId: string | undefined,
    options: CancelPersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    if (isTerminalDispatch(existing.state)) return existing;
    const requested = await this.requestCancellation(existing, reason, controlId);
    if (isTerminalDispatch(requested.state)) {
      // What waited behind it can go on now.
      this.startSubmittedPump(requested.personaId);
      return this.settleTerminalProjections(requested);
    }
    const control = this.work.pumps.get(requested.personaId);
    if (control?.activeDispatchId === requested.id) control.activeAbort?.abort();
    const pump = this.pump(requested.personaId);
    if (options.waitForCompletion) {
      void pump.catch((error) => {
        log.error(`Persona cancellation pump failed for ${requested.personaId}:`, error);
      });
      return this.wait(requested.id, options);
    }
    await pump;
    return (await this.get(requested.id)) ?? requested;
  }

  async cancel(
    input: CancelPersonaFlowDispatchInput,
    options: CancelPersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    this.validateIdentity(input);
    for (const [dispatchId, notice] of [...this.busyNotices()]) {
      if (notice.personaId === input.personaId && (
        notice.activityId === input.activityId
        || (input.conversationId !== undefined && notice.conversationId === input.conversationId)
      )) {
        this.clearBusyNotice(dispatchId, true);
      }
    }
    const existing = await this.findOwningDispatch(input);
    this.clearBusyNotice(existing.id, true);
    return this.cancelExisting(existing, input.reason, undefined, options);
  }

  /**
   * Cancel a durable dispatch before it necessarily owns an Activity. Task
   * controls need this path because queued work has no Activity attribution
   * yet, while the dispatch id is already durable and Persona-scoped.
   */
  async cancelById(
    input: CancelPersonaFlowDispatchByIdInput,
    options: CancelPersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    EnduringAgentIdSchema.parse(input.personaId);
    EnduringAgentIdSchema.parse(input.dispatchId);
    if (input.controlId !== undefined) EnduringAgentIdSchema.parse(input.controlId);
    const notice = this.busyNotices().get(input.dispatchId);
    if (notice?.personaId === input.personaId) this.clearBusyNotice(input.dispatchId, true);
    const existing = await this.get(input.dispatchId);
    if (!existing || existing.personaId !== input.personaId) {
      throw new PersonaFlowDispatchIdNotFoundError(input.personaId, input.dispatchId);
    }
    return this.cancelExisting(existing, input.reason, input.controlId, options);
  }

  /**
   * The chat of this work was deleted. What has begun stops where it is and waits, as after a restart of FLUJO, so that
   * it goes on once the chat is back. What has not begun is over.
   */
  async putAside({ personaId, dispatchId }: { personaId: string; dispatchId: string }): Promise<void> {
    const existing = await this.get(dispatchId);
    if (!existing || isTerminalDispatch(existing.state)) return;
    if (existing.startedAt === undefined) {
      await this.cancelById({ personaId, dispatchId, reason: 'The chat was deleted.' }, { waitForCompletion: true });
      return;
    }
    await this.inWorkspace(() => withPersonaRuntimeLock(personaId, async () => {
      const record = await this.get(dispatchId);
      if (record?.state === 'queued') await this.save(this.waitingForResume(record, record.resumeFromWaitingReason));
    }));
    const control = this.work.pumps.get(personaId);
    if (control?.activeDispatchId === dispatchId) control.activeAbort?.abort();
    await this.until(dispatchId, ({ state }) => state !== 'running');
  }

  private waitingForResume(
    record: PersonaFlowDispatchRecord,
    waitingReason: PersonaFlowDispatchRecord['waitingReason'] = 'running',
  ): PersonaFlowDispatchRecord {
    const now = Math.max(runtimeClock.now(), record.updatedAt);
    return {
      ...record,
      state: 'waiting',
      // Interrupted work would go on by itself.
      waitingReason: waitingReason === 'interrupted' ? 'running' : waitingReason,
      resumePreparationRequired: false,
      resumeSettledAt: record.resumeRequestedAt ? now : record.resumeSettledAt,
      updatedAt: now,
    };
  }

  /**
   * Its run came to rest without an end. A waiting claimed item is not reacquired until an explicit resume. Returns
   * whether the Persona is free for its other work.
   */
  private rest(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
    waitingReason: PersonaFlowDispatchRecord['waitingReason'],
    facts: Pick<PersonaFlowDispatchRecord, 'outcome' | 'lastError'> = {},
  ): Promise<boolean> {
    return this.changeAsOne(record.id, () => this.putToRest(record, fence, waitingReason, facts));
  }

  private async putToRest(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
    waitingReason: PersonaFlowDispatchRecord['waitingReason'],
    facts: Pick<PersonaFlowDispatchRecord, 'outcome' | 'lastError'>,
  ): Promise<boolean> {
    let cancellation: PersonaFlowDispatchRecord | undefined;
    const waitingRecord = await this.untilStored(record, () => this.inWorkspace(() => withPersonaRuntimeLock(
      record.personaId,
      async () => {
        const latest = (await this.get(record.id)) ?? record;
        if (latest.cancellationRequestedAt) {
          cancellation = latest;
          return latest;
        }
        return this.save({ ...this.waitingForResume(latest, waitingReason), ...facts });
      },
    )));
    if (cancellation) {
      await this.completeCancellation(cancellation, fence);
      return true;
    }
    try {
      await this.untilStored(record, () => this.inWorkspace(() => this.dependencies.releasePersonaActivityLease(fence)));
      return true;
    } catch {
      await this.saveTerminalError(waitingRecord, leaseLostDispatchError());
      return false;
    }
  }

  /** Keep the durable dispatch and mailbox ordering bucket aligned with its Task. */
  async reprioritizeWorkItem(
    input: ReprioritizePersonaWorkItemDispatchInput,
  ): Promise<PersonaFlowDispatchRecord[]> {
    EnduringAgentIdSchema.parse(input.personaId);
    EnduringAgentIdSchema.parse(input.workItemId);
    z.enum(PERSONA_PRIORITIES).parse(input.priority);
    return this.inWorkspace(() => withPersonaRuntimeLock(input.personaId, async (lock) => {
      const matching = (await this.list(input.personaId, ({ state }) => state === 'open')).filter((record) => (
        !isTerminalDispatch(record.state)
        && record.admission.kind === 'assignment'
        && record.admission.source.kind === 'assignment'
        && record.admission.source.sourceId === input.workItemId
        && Boolean(record.mailboxItemId)
      ));
      const updated: PersonaFlowDispatchRecord[] = [];
      for (const record of matching) {
        const current = (await this.get(record.id)) ?? record;
        if (isTerminalDispatch(current.state) || !current.mailboxItemId) continue;
        const mailbox = await this.dependencies.reprioritizePersonaMailboxItemWithinRuntimeLock({
          personaId: input.personaId,
          mailboxItemId: current.mailboxItemId,
          priority: input.priority,
        }, lock);
        if (
          mailbox.item.status !== 'queued'
          || (!mailbox.changed && current.admission.priority === input.priority)
        ) continue;
        await lock.assertOwned();
        updated.push(await this.save({
          ...current,
          admission: { ...current.admission, priority: input.priority },
          updatedAt: Math.max(runtimeClock.now(), current.updatedAt + 1, mailbox.item.updatedAt),
        }));
      }
      return updated;
    }));
  }

  /** Move queued Task work within its current priority bucket. */
  async moveWorkItem(
    input: MovePersonaWorkItemDispatchInput,
  ): Promise<MovePersonaWorkItemDispatchResult> {
    EnduringAgentIdSchema.parse(input.personaId);
    EnduringAgentIdSchema.parse(input.workItemId);
    z.enum(['earlier', 'later']).parse(input.direction);
    return this.inWorkspace(() => withPersonaRuntimeLock(input.personaId, async (lock) => {
      const matching = (await this.list(input.personaId, ({ state }) => state === 'open'))
        .filter((record) => (
          record.state === 'queued'
          && record.admission.kind === 'assignment'
          && record.admission.source.kind === 'assignment'
          && record.admission.source.sourceId === input.workItemId
          && Boolean(record.mailboxItemId)
        ))
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
      for (const record of matching) {
        const current = (await this.get(record.id)) ?? record;
        if (current.state !== 'queued' || !current.mailboxItemId) continue;
        const mailbox = await this.dependencies.getPersonaMailboxItem(input.personaId, current.mailboxItemId);
        if (!mailbox || mailbox.personaId !== input.personaId || mailbox.status !== 'queued') continue;
        const result = await this.dependencies.movePersonaMailboxItemWithinRuntimeLock({
          personaId: input.personaId,
          mailboxItemId: current.mailboxItemId,
          direction: input.direction,
        }, lock);
        return { found: true, moved: result.moved };
      }
      return { found: false, moved: false };
    }));
  }

  private routeInput(record: PersonaFlowDispatchRecord): Record<string, unknown> {
    return {
      personaId: record.personaId,
      // Stable private id; the Activity runtime hashes it before persistence.
      idempotencyKey: record.id,
      kind: record.admission.kind,
      priority: record.admission.priority,
      source: {
        ...record.admission.source,
        idempotencyKey: record.id,
      },
      ...(record.admission.behaviorSlotKey
        ? { behaviorSlotKey: record.admission.behaviorSlotKey }
        : {}),
      ...(record.admission.relationKey ? { relationKey: record.admission.relationKey } : {}),
      ...(record.admission.relatedAction ? { relatedAction: record.admission.relatedAction } : {}),
      ...(record.admission.summary ? { summary: record.admission.summary } : {}),
      ...(record.admission.notBefore !== undefined
        ? { notBefore: record.admission.notBefore }
        : {}),
      payloadRef: record.id,
    };
  }

  /** Notes where the mailbox put this work. */
  private async saveRoute(record: PersonaFlowDispatchRecord, routed: RoutePersonaMailboxResult): Promise<PersonaFlowDispatchRecord> {
    if (routed.item.personaId !== record.personaId || routed.item.payloadRef !== record.id) {
      throw new PersonaFlowDispatchCorruptionError(
        record.id,
        'Mailbox routing returned a foreign Persona or payload reference.',
      );
    }
    const coalesced = routed.decision === 'steered'
      || routed.decision === 'coalesced'
      || (routed.item.status === 'coalesced'
        && routed.item.deliveryStatus === 'pending'
        && (routed.item.routingDecision === 'steer'
          || routed.item.routingDecision === 'coalesce'));
    const enterDeliveryWaiting = coalesced
      && record.state === 'queued'
      && !record.cancellationRequestedAt;
    return this.save({
      ...record,
      state: enterDeliveryWaiting ? 'waiting' : record.state,
      ...(enterDeliveryWaiting ? { waitingReason: 'delivery' as const } : {}),
      mailboxItemId: routed.item.id,
      routingDecision: routed.decision,
      ...(routed.targetActivityId ? { targetActivityId: routed.targetActivityId } : {}),
      lastError: undefined,
      updatedAt: Math.max(runtimeClock.now(), record.updatedAt, routed.item.updatedAt),
    });
  }

  /** An earlier FLUJO noted the place of work only after the mailbox had it, and could end in between. */
  private notePlaceInMailbox(record: PersonaFlowDispatchRecord, mailboxItemId: string): Promise<PersonaFlowDispatchRecord> {
    return this.inWorkspace(() => withPersonaRuntimeLock(record.personaId, async () => {
      const latest = (await this.get(record.id)) ?? record;
      if (latest.mailboxItemId || isTerminalDispatch(latest.state)) return latest;
      return this.save({ ...latest, mailboxItemId, updatedAt: Math.max(runtimeClock.now(), latest.updatedAt) });
    }));
  }

  /** Work that says it has a place in the mailbox, but was cut off before it got there, has none. */
  private async withoutLostPlace(record: PersonaFlowDispatchRecord): Promise<PersonaFlowDispatchRecord> {
    if (!record.mailboxItemId || isTerminalDispatch(record.state)
      || await this.dependencies.getPersonaMailboxItem(record.personaId, record.mailboxItemId)) return record;
    return {
      ...record, state: 'queued', waitingReason: undefined, mailboxItemId: undefined, routingDecision: undefined, targetActivityId: undefined,
    };
  }

  /** Puts work into the mailbox and saves both in one go. Work that has its place there already keeps it. */
  private async route(
    record: PersonaFlowDispatchRecord,
    validateAdmission?: () => Promise<void>,
    saveWithIt?: () => Promise<void>,
  ): Promise<Pick<PersonaFlowDispatchSubmission, 'dispatch' | 'decision' | 'duplicate'>> {
    let isAdmitted = false;
    try {
      return await this.inWorkspace(() => withPersonaRuntimeLock(record.personaId, async (lock) => {
        await validateAdmission?.();
        const persona = await this.dependencies.getPersona(record.personaId);
        if (persona?.id !== record.personaId) {
          throw new Error(`Persona ${JSON.stringify(record.personaId)} not found in this workspace.`);
        }
        const stored = await this.get(record.id);
        if (stored && (stored.requestHash !== record.requestHash || stored.idempotencyDigest !== record.idempotencyDigest)) {
          throw new PersonaFlowDispatchConflictError(record.id);
        }
        const current = await this.withoutLostPlace(stored ?? record);
        if (isTerminalDispatch(current.state) || (current.mailboxItemId && current.routingDecision)) {
          return { dispatch: current, decision: current.routingDecision ?? 'duplicate', duplicate: true };
        }
        isAdmitted = true;
        await this.assertGoalDispatchCurrent(current, true);
        return saveTogether(async () => {
          let dispatch = current;
          const { decision } = await this.dependencies.routePersonaMailboxItemWithinRuntimeLock(this.routeInput(current), lock, {
            linkedMachine: limitedMachine(current.linkedMachine),
            startedBy: current.startedBy,
            saveBefore: async (routed) => { dispatch = await this.saveRoute(current, routed); },
          });
          await saveWithIt?.();
          return { dispatch, decision, duplicate: decision === 'duplicate' };
        });
      }));
    } catch (error) {
      if (isAdmitted) await this.noteUnrouted(record, error);
      throw error;
    }
  }

  private async noteUnrouted(record: PersonaFlowDispatchRecord, error: unknown): Promise<void> {
    await this.inWorkspace(() => withPersonaRuntimeLock(record.personaId, async () => {
      const current = (await this.get(record.id)) ?? record;
      if (isTerminalDispatch(current.state)) return;
      if (error instanceof Error && 'code' in error && error.code === 'PERSONA_GOAL_NOT_CURRENT'
        && !current.mailboxItemId && !current.activityId) {
        const now = Math.max(runtimeClock.now(), current.updatedAt + 1);
        await this.save({ ...current, state: 'cancelled',
          cancellationRequestedAt: now,
          cancellationReason: 'The ongoing goal no longer authorizes this round.',
          completedAt: now, updatedAt: now, lastError: undefined,
        });
        return;
      }
      await this.save({
        ...current,
        lastError: dispatchError('ROUTING_FAILED', error, 'Mailbox routing failed.'),
        updatedAt: Math.max(runtimeClock.now(), current.updatedAt),
      });
    }));
  }

  /** Persisted goal ownership also applies during replay, when submit callbacks are gone. */
  private async assertGoalDispatchCurrent(record: PersonaFlowDispatchRecord, requireReady: boolean): Promise<void> {
    if (record.admission.kind !== 'assignment' || !record.admission.source.sourceId) return;
    const { assertPersonaGoalDispatchCurrent } = await import('./goalRuntime');
    await assertPersonaGoalDispatchCurrent({
      personaId: record.personaId,
      taskId: record.admission.source.sourceId,
      dispatchId: record.id,
      requireReady,
    });
  }

  /** Keep detached completion reporting outside submit's request-payload scope. */
  private startSubmittedPump(personaId: string): void {
    void this.pump(personaId).catch((error) => {
      log.error(`Persona Flow pump failed for ${personaId}:`, error);
    });
  }

  async submit(
    input: SubmitPersonaFlowDispatchInput,
    options: SubmitPersonaFlowDispatchOptions = {},
    saveWithIt?: () => Promise<void>,
  ): Promise<PersonaFlowDispatchSubmission> {
    EnduringAgentIdSchema.parse(input.personaId);
    if (input.workspaceId !== undefined && input.workspaceId !== this.workspaceId) {
      throw new TypeError(
        `Dispatch workspace ${JSON.stringify(input.workspaceId)} does not match active workspace.`,
      );
    }
    if (this.work.quiescedPersonas.has(input.personaId)) {
      throw new PersonaFlowDispatcherQuiescedError(input.personaId);
    }
    const linkedMachine = linkedMachineMark();
    const startedBy = currentStarter();
    const rawKey = input.idempotencyKey.trim();
    if (!rawKey || rawKey.length > 512) {
      throw new TypeError('idempotencyKey must contain 1-512 characters.');
    }
    const idempotencyDigest = sha256(rawKey);
    const admission = normalizeAdmission(input);
    const flowInput = cloneSerializableFlowInput(input.flowInput);
    const maintenancePlan = input.maintenancePlan
      ? MemoryMaintenancePlanSchema.parse(input.maintenancePlan)
      : undefined;
    if (maintenancePlan && input.kind !== 'maintenance') {
      throw new TypeError('Only a maintenance dispatch may carry a maintenance evidence plan.');
    }
    const hash = requestHash(
      this.workspaceId,
      input.personaId,
      admission,
      flowInput,
      maintenancePlan,
    );
    const id = personaFlowDispatchId(input.personaId, rawKey, this.workspaceId);

    const now = runtimeClock.now();
    let routed: PersonaFlowDispatchSubmission = await this.route({
      schemaVersion: PERSONA_FLOW_DISPATCH_SCHEMA_VERSION,
      id,
      workspaceId: this.workspaceId,
      personaId: input.personaId,
      idempotencyDigest,
      requestHash: hash,
      state: 'queued',
      admission,
      flowInput,
      ...(linkedMachine ? { linkedMachine } : {}),
      ...(startedBy ? { startedBy } : {}),
      ...(maintenancePlan ? { maintenancePlan } : {}),
      createdAt: now,
      updatedAt: now,
    }, options.validateAdmission, saveWithIt);
    if (routed.dispatch.state === 'queued' && options.startPump !== false) {
      this.startSubmittedPump(input.personaId);
    }
    if (options.waitForCompletion) {
      routed = {
        ...routed,
        dispatch: await this.wait(routed.dispatch.id, options),
      };
    }
    return routed;
  }

  /** Another FLUJO holds this agent. It can be done, or gone, long before its lease runs out. */
  private wakeWhenFree(personaId: string, leaseEnds: number): void {
    this.armPersonaBusyNotices(personaId);
    this.scheduleWake(personaId, Math.min(leaseEnds, runtimeClock.now() + BUSY_LOOK_AGAIN_MS), async () => {
      const isHeld = runtimeClock.now() < leaseEnds && await this.inWorkspace(async () => {
        const lease = await getPersonaLease(personaId);
        return lease?.status === 'active' && !await hasEnded(lease);
      }).catch(() => false);
      if (isHeld) this.wakeWhenFree(personaId, leaseEnds);
      else await this.pump(personaId);
    });
  }

  private scheduleWake(personaId: string, at: number, wake = () => this.pump(personaId)): void {
    if (this.work.quiescedPersonas.has(personaId)) return;
    const existing = this.work.wakeTimers.get(personaId);
    if (existing && existing.at <= at) return;
    existing?.timer.clear();
    const delay = Math.max(1, Math.min(at - runtimeClock.now() + 5, 0x7fffffff));
    const timer = runtimeClock.setTimer(() => {
      this.work.wakeTimers.delete(personaId);
      void wake().catch((error) => {
        log.error(`Deferred Persona Flow pump failed for ${personaId}:`, error);
      });
    }, delay);
    timer.unref();
    this.work.wakeTimers.set(personaId, { at, timer });
  }

  private steeringMessage(record: PersonaFlowDispatchRecord): FlujoChatMessage | null {
    if (!record.flowInput) return null;
    const messages = record.flowInput.messages;
    if (Array.isArray(messages)) {
      const source = [...messages].reverse().find((message) => (
        typeof message === 'object'
        && message !== null
        && 'role' in message
        && message.role === 'user'
        && 'content' in message
      ));
      if (source && typeof source === 'object') {
        return {
          ...(source as FlujoChatMessage),
          id: record.id,
          timestamp: record.createdAt,
          role: 'user',
        } as FlujoChatMessage;
      }
    }
    if (record.flowInput.prompt !== undefined) {
      return {
        id: record.id,
        timestamp: record.createdAt,
        role: 'user',
        content: record.flowInput.prompt,
      };
    }
    return null;
  }

  private serializeRelatedInputOperation(
    fence: PersonaLeaseFence,
    operation: () => Promise<void>,
  ): Promise<void> {
    return oneAfterTheOther(this.work.deliveryChains, fence.activityId, () => this.inWorkspace(operation));
  }

  /**
   * Materialize pending related inputs in the process-local steering inbox.
   * Polling is deliberately delivery-side-effect-free: the durable mailbox is
   * acknowledged only after runFlow has folded the stable message id into its
   * append-only transcript at a safe boundary.
   */
  private async pollRelatedInputs(
    fence: PersonaLeaseFence,
    conversationId: string,
  ): Promise<void> {
    await this.serializeRelatedInputOperation(fence, async () => {
      const pending = await this.dependencies.listPendingPersonaActivityDeliveries(fence);
      for (const item of pending) {
        const payloadRef = item.payloadRef;
        let dispatch: PersonaFlowDispatchRecord | null = null;
        try {
          dispatch = payloadRef?.startsWith('dispatch_')
            ? await this.get(payloadRef)
            : null;
        } catch (error) {
          log.error(`Corrupt routed Persona payload ${JSON.stringify(payloadRef)}:`, error);
          continue;
        }
        if (
          !dispatch
          || !dispatch.flowInput
          || dispatch.personaId !== fence.personaId
          || dispatch.mailboxItemId !== item.id
          || dispatch.targetActivityId !== fence.activityId
          || dispatch.state !== 'waiting'
          || dispatch.waitingReason !== 'delivery'
        ) {
          log.error(
            `Rejected invalid routed Persona payload ${JSON.stringify(payloadRef)} for Activity ${fence.activityId}.`,
          );
          continue;
        }
        const message = this.steeringMessage(dispatch);
        if (!message) {
          await this.dependencies.rejectPersonaActivityDelivery({
            ...fence,
            mailboxItemId: item.id,
          });
          try {
            await this.saveTerminalError(
              dispatch,
              dispatchError(
                'DELIVERY_UNSUPPORTED',
                'Routed input has neither a user message nor a prompt.',
                'Routed input cannot be delivered to the active Flow.',
              ),
            );
          } catch (error) {
            // The rejected mailbox item is the recovery marker. Do not fail the
            // target Activity because its private dispatch projection could not
            // be updated; reconciliation repairs this boundary.
            log.error(`Deferred rejected delivery projection for ${dispatch.id}:`, error);
          }
          continue;
        }
        if (!peekSteeringMessages(conversationId).some((candidate) => candidate.id === message.id)) {
          enqueueSteeringMessage(conversationId, message);
        }
      }
    });
  }

  private async completeRelatedDispatch(
    dispatch: PersonaFlowDispatchRecord,
    item: PersonaMailboxItem,
    conversationId?: string,
  ): Promise<void> {
    await withPersonaRuntimeLock(dispatch.personaId, async (lock) => {
      const latest = (await this.get(dispatch.id)) ?? dispatch;
      if (isTerminalDispatch(latest.state)) return;
      const now = Math.max(runtimeClock.now(), latest.updatedAt, item.updatedAt);
      if (latest.cancellationRequestedAt) {
        await this.save({
          ...latest,
          state: 'cancelled',
          waitingReason: undefined,
          error: undefined,
          lastError: undefined,
          updatedAt: now,
          completedAt: now,
        });
        return;
      }
      const targetId = latest.targetActivityId;
      const target = targetId
        ? await this.dependencies.getPersonaActivity(latest.personaId, targetId)
        : null;
      const revisionId = target?.behaviorRevisionId;
      if (
        !target
        || target.personaId !== latest.personaId
        || target.id !== targetId
        || !revisionId
      ) {
        await this.saveTerminalErrorWithinRuntimeLock(
          latest,
          dispatchError(
            'DELIVERY_TARGET_INVALID',
            'Routed input target lost its Behavior attribution.',
            'Routed input target is invalid.',
          ),
          lock,
        );
        return;
      }
      const deliveryStatus = item.routingDecision === 'steer'
        || latest.routingDecision === 'steered'
        ? 'steered' as const
        : 'coalesced' as const;
      const deliveredConversationId = target.conversationId ?? conversationId;
      await this.save({
        ...latest,
        state: 'completed',
        waitingReason: undefined,
        activityId: target.id,
        behaviorRevisionId: revisionId,
        outcome: {
          status: deliveryStatus,
          ...(deliveredConversationId ? { conversationId: deliveredConversationId } : {}),
          ...(target.runId ? { runId: target.runId } : {}),
          personaId: latest.personaId,
          activityId: target.id,
          behaviorRevisionId: revisionId,
        },
        error: undefined,
        lastError: undefined,
        updatedAt: now,
        completedAt: now,
      });
    });
  }

  /**
   * Mailbox acknowledgement follows transcript durability. The mailbox write
   * is the recovery marker and intentionally happens before the private
   * dispatch projection; reconciliation repairs a crash between those writes.
   */
  private async acknowledgeRelatedInputs(
    fence: PersonaLeaseFence,
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<void> {
    const ids = [...new Set(messageIds)]
      .filter((id) => typeof id === 'string' && id.startsWith('dispatch_'));
    await this.serializeRelatedInputOperation(fence, async () => {
      for (const id of ids) {
        assertSafeCollectionId(id);
        const dispatch = await this.get(id);
        if (!dispatch || dispatch.personaId !== fence.personaId) continue;
        if (
          dispatch.targetActivityId !== fence.activityId
          || !dispatch.mailboxItemId
        ) {
          throw new PersonaFlowDispatchCorruptionError(
            dispatch.id,
            'Related input acknowledgement crossed an Activity boundary.',
          );
        }
        const item = await this.dependencies.getPersonaMailboxItem(fence.personaId, dispatch.mailboxItemId);
        if (
          !item
          || item.personaId !== fence.personaId
          || item.id !== dispatch.mailboxItemId
          || item.payloadRef !== dispatch.id
          || item.status !== 'coalesced'
          || item.targetActivityId !== fence.activityId
          || (item.routingDecision !== 'steer' && item.routingDecision !== 'coalesce')
          || (item.deliveryStatus !== 'pending' && item.deliveryStatus !== 'delivered')
        ) {
          throw new PersonaFlowDispatchCorruptionError(
            dispatch.id,
            'Related input mailbox ownership changed before acknowledgement.',
          );
        }
        const acknowledged = await this.dependencies.acknowledgePersonaActivityDelivery({
          ...fence,
          mailboxItemId: item.id,
        });
        await this.completeRelatedDispatch(dispatch, acknowledged, conversationId);
      }
    });
  }

  private async interruptionRequested(fence: PersonaLeaseFence): Promise<boolean> {
    const activity = await this.inWorkspace(() => this.dependencies.getPersonaActivity(
      fence.personaId,
      fence.activityId,
    ));
    return Boolean(
      activity
      && activity.personaId === fence.personaId
      && activity.interruptionRequestedByMailboxItemId,
    );
  }

  /** A run that only waits for a person ends when its Persona has other work: its chat goes on with the answer later. */
  private async makeRoom(atWork: PersonaFlowDispatchRecord | null): Promise<void> {
    const chat = atWork?.flowInput?.conversationId;
    if (!chat || !isWaitingForPerson(getConversationStates().get(chat))) return;
    if (await hasWorkInLine(atWork.personaId, chat)) parkWhenOnlyWaits(chat);
  }

  private beginHeartbeat(
    fence: PersonaLeaseFence,
    dispatchId: string,
    abortController: AbortController,
  ): HeartbeatControl {
    let stopped = false;
    let leaseLost = false;
    let interruption = false;
    let cancellation = false;
    let held = { renewedAt: runtimeClock.now(), expiresAt: runtimeClock.now() + this.leaseTtlMs };
    let timer: PersonaRuntimeTimer | undefined;
    let inFlight: Promise<void> | undefined;
    const letGo = noteLeaseAtWork(fence.leaseId);
    const lose = () => {
      leaseLost = true;
      letGo();
    };

    const schedule = () => {
      if (stopped) return;
      timer = runtimeClock.setTimer(() => {
        if (stopped) return;
        inFlight = this.inWorkspace(async () => {
          try {
            const renewal = await this.withinLeaseLifetime(this.dependencies.renewPersonaActivityLease({
              ...fence,
              ttlMs: this.leaseTtlMs,
            }));
            if (!renewal.settled) {
              log.warn(`Persona lease renewal for dispatch ${dispatchId} did not answer within the lease's `
                + `${this.leaseTtlMs} ms lifetime; the lease has expired, so this dispatch stops as lease-lost.`);
              throw new Error('Persona lease renewal did not answer.');
            }
            held = renewal.value;
          } catch (error) {
            if (isPersonaActivityLost(error, fence) || (runtimeClock.now() >= leaseTerm(held) && !isStorageError(error))) {
              lose();
              abortController.abort();
              inFlight = undefined;
              return;
            }
            log.warn(`Could not renew the Persona lease of dispatch ${dispatchId}; trying again`, error);
          }
          try {
            interruption = await this.interruptionRequested(fence);
            if (interruption) abortController.abort();
          } catch {
            // A read failure is not proof that authority was lost, so retry the
            // observation on the next bounded heartbeat.
          }
          try {
            const current = await this.get(dispatchId);
            cancellation = Boolean(current?.cancellationRequestedAt);
            if (cancellation) abortController.abort();
            else await this.makeRoom(current);
          } catch {
            // A payload read failure is not proof the lease was lost. The next
            // heartbeat or authority assertion will retry it.
          } finally {
            inFlight = undefined;
            if (!leaseLost && !interruption && !cancellation) schedule();
          }
        });
      }, this.heartbeatIntervalMs);
      timer.unref();
    };
    schedule();

    const stop = async () => {
      stopped = true;
      if (timer) timer.clear();
      if (!inFlight) return;
      const round = await this.withinLeaseLifetime(inFlight);
      if (round.settled) return;
      log.warn(`Persona heartbeat for dispatch ${dispatchId} did not finish within the lease's `
        + `${this.leaseTtlMs} ms lifetime; stopping without it and treating the lease as lost.`);
      lose();
    };
    return {
      lost: () => leaseLost,
      interrupted: () => interruption,
      cancelled: () => cancellation,
      stop,
      end: () => stop().finally(letGo),
    };
  }

  /** A lease call that outlives the lease it serves can no longer keep it. */
  private withinLeaseLifetime<T>(work: Promise<T>): Promise<ProgressWaitOutcome<T>> {
    return waitWhileProgressing(work, {
      allowedQuietMs: this.leaseTtlMs, clock: runtimeClock,
      heldUp: () => areWorkspaceWritesHeld(this.workspaceId),
    });
  }

  private async saveTerminalError(
    record: PersonaFlowDispatchRecord,
    error: PersonaFlowDispatchError,
  ): Promise<PersonaFlowDispatchRecord> {
    return this.inWorkspace(() => withPersonaRuntimeLock(
      record.personaId,
      (lock) => this.saveTerminalErrorWithinRuntimeLock(record, error, lock),
    ));
  }

  /**
   * Task projection is retryable and must never roll back an authoritative
   * Activity/dispatch terminal transition. Reconciliation revisits terminal
   * dispatches after restart if this best-effort projection is interrupted.
   */
  private async synchronizeAssignedWorkItem(activity: PersonaActivity): Promise<boolean> {
    let synchronized = true;
    try {
      await this.inWorkspace(() => (
        this.dependencies.synchronizeAssignedWorkItemFromActivity(activity)
      ));
    } catch (error) {
      synchronized = false;
      log.warn(`Deferred Task lifecycle synchronization for Activity ${activity.id}:`, error);
    }
    await this.recordBehaviorOutcome(activity);
    return synchronized;
  }

  /**
   * Outcome measurement for an activated Behavior proposal (issue #455). The
   * rollout gate defaults off, making this a no-write call. Recording is
   * idempotent per Activity and must never fail a dispatch, so it is deferred
   * rather than taken inside the runtime lock.
   */
  private async recordBehaviorOutcome(activity: PersonaActivity): Promise<void> {
    await this.inWorkspace(() => recordBehaviorOutcomeSampleSafely(activity));
  }

  private async synchronizeAssignedWorkItemWithinRuntimeLock(
    activity: PersonaActivity,
    lock: PersonaRuntimeLock,
  ): Promise<boolean> {
    try {
      await this.dependencies.synchronizeAssignedWorkItemFromActivityWithinRuntimeLock(
        activity,
        lock,
      );
      return true;
    } catch (error) {
      log.warn(`Deferred atomic Task synchronization for Activity ${activity.id}:`, error);
      return false;
    }
  }

  private async saveTerminalErrorWithinRuntimeLock(
    record: PersonaFlowDispatchRecord,
    error: PersonaFlowDispatchError,
    lock: PersonaRuntimeLock,
  ): Promise<PersonaFlowDispatchRecord> {
    await lock.assertOwned();
    const latest = (await this.get(record.id).catch(() => null)) ?? record;
    if (isTerminalDispatch(latest.state) || latest.cancellationRequestedAt) return latest;
    const now = Math.max(runtimeClock.now(), latest.updatedAt);
    return this.save({
      ...latest,
      state: 'error',
      waitingReason: undefined,
      resumePreparationRequired: false,
      resumeSettledAt: latest.resumeRequestedAt ? now : latest.resumeSettledAt,
      error,
      lastError: undefined,
      completedAt: now,
      updatedAt: now,
    });
  }

  private async failClaimWithoutPayload(
    claim: PersonaActivityClaim,
    cause: unknown,
  ): Promise<void> {
    const fence = fenceForClaim(claim);
    const error = dispatchError(
      'PAYLOAD_MISSING_OR_CORRUPT',
      cause,
      'The claimed mailbox item has no valid Flow dispatch payload.',
    );
    try {
      const completion = await this.inWorkspace(() => this.dependencies.completePersonaActivity({
        ...fence,
        status: 'error',
        error: error.message,
      }));
      await this.synchronizeAssignedWorkItem(completion.activity);
    } catch {
      // The runtime remains authoritative. If this fence was lost it will close
      // uncertain work on expiry; never attempt a second execution here.
    }
    const requestedRef = claim.mailboxItem.payloadRef;
    let id: string;
    try {
      if (!requestedRef) throw new Error('missing');
      assertSafeCollectionId(requestedRef);
      id = requestedRef;
    } catch {
      id = stableEnduringAgentId('dispatch', {
        purpose: 'persona-flow-dispatch-recovery-error-v1',
        workspaceId: this.workspaceId,
        mailboxItemId: claim.mailboxItem.id,
      });
    }
    const existing = await this.get(id).catch(() => null);
    const now = runtimeClock.now();
    await this.save({
      schemaVersion: PERSONA_FLOW_DISPATCH_SCHEMA_VERSION,
      id,
      workspaceId: this.workspaceId,
      personaId: claim.activity.personaId,
      idempotencyDigest: sha256(id),
      requestHash: sha256(canonicalJson({ mailboxItemId: claim.mailboxItem.id, error: error.code })),
      state: 'error',
      admission: existing?.admission ?? {
        kind: claim.mailboxItem.kind,
        priority: claim.mailboxItem.priority,
        source: {
          kind: claim.mailboxItem.source.kind,
          ...(claim.mailboxItem.source.sourceId
            ? { sourceId: claim.mailboxItem.source.sourceId }
            : {}),
        },
        ...(claim.mailboxItem.behaviorSlotKey
          ? { behaviorSlotKey: claim.mailboxItem.behaviorSlotKey }
          : {}),
        ...(claim.mailboxItem.relationKey
          ? { relationKey: claim.mailboxItem.relationKey }
          : {}),
        ...(claim.mailboxItem.summary ? { summary: claim.mailboxItem.summary } : {}),
      },
      mailboxItemId: claim.mailboxItem.id,
      activityId: claim.activity.id,
      behaviorRevisionId: claim.activity.behaviorRevisionId,
      error,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      completedAt: now,
    });
  }

  private validateClaim(
    claim: PersonaActivityClaim,
    record: PersonaFlowDispatchRecord,
    revision: BehaviorRevision,
  ): void {
    if (
      claim.lease.workspaceId !== this.workspaceId
      || claim.activity.personaId !== record.personaId
      || claim.mailboxItem.personaId !== record.personaId
      || claim.mailboxItem.id !== record.mailboxItemId
      || claim.mailboxItem.payloadRef !== record.id
      || !claim.activity.behaviorRevisionId
      || claim.activity.behaviorRevisionId !== revision.id
      || revision.personaId !== record.personaId
      || revision.behaviorId !== claim.activity.behaviorId
    ) {
      throw new PersonaFlowDispatchCorruptionError(
        record.id,
        'Claim, dispatch payload, and pinned Behavior revision do not agree.',
      );
    }
  }

  /** Puts work away. The right to work is kept meanwhile, so nobody takes over what a full disk keeps from being saved. */
  private untilStored<T>(record: PersonaFlowDispatchRecord, save: () => Promise<T>): Promise<T> {
    return saveUntilStored(save, { kind: 'chat', id: record.flowInput?.conversationId ?? record.id });
  }

  private async commitTerminal(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
    requested: TerminalDispatchRequest,
  ): Promise<PersonaFlowDispatchRecord> {
    const conversationId = record.flowInput?.conversationId;
    const hadWaited = record.resumeRequestedAt !== undefined || record.state === 'waiting';
    const terminal = await this.changeAsOne(record.id, async () => {
      if (conversationId) await chatSaved(conversationId);
      return this.performTerminalCommit(record, fence, requested);
    });
    if (conversationId && hadWaited) {
      void import('@/backend/execution/flow/bringResult')
        .then(({ bringResult }) => this.inWorkspace(() => bringResult(conversationId)))
        .catch(() => undefined);
    }
    return terminal;
  }

  /** Whoever waits for this dispatch goes on once all of the change is made. */
  private async changeAsOne<Result>(dispatchId: string, change: () => Promise<Result>): Promise<Result> {
    const { commitsUnderWay } = this.work;
    commitsUnderWay.set(dispatchId, (commitsUnderWay.get(dispatchId) ?? 0) + 1);
    try {
      return await change();
    } finally {
      const remaining = (commitsUnderWay.get(dispatchId) ?? 1) - 1;
      if (remaining > 0) commitsUnderWay.set(dispatchId, remaining);
      else commitsUnderWay.delete(dispatchId);
      this.notify(dispatchId);
    }
  }

  private async performTerminalCommit(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
    requested: TerminalDispatchRequest,
  ): Promise<PersonaFlowDispatchRecord> {
    let completion: CompletedPersonaActivity | undefined;
    let assignmentSynchronized = false;
    const decidedAt = runtimeClock.now();
    let terminal = await this.untilStored(record, () => this.inWorkspace(() => withPersonaRuntimeLock(
      record.personaId,
      (lock) => saveTogether(async () => {
        const latest = (await this.get(record.id)) ?? record;
        if (isTerminalDispatch(latest.state)) return latest;

        // This read and the authoritative Activity transition share the same
        // Persona lock as cancel(). Whichever lock acquisition happens first
        // owns terminal precedence; no stale post-run save can erase it.
        const effectiveStatus = latest.cancellationRequestedAt
          ? 'cancelled' as const
          : requested.status;
        if (effectiveStatus === 'error' && !requested.error) {
          throw new PersonaFlowDispatchCorruptionError(
            latest.id,
            'An errored terminal dispatch requires a sanitized error.',
          );
        }
        const reportedActivity = await this.dependencies.getPersonaActivity(record.personaId, fence.activityId);
        const semanticOutcome = semanticOutcomeFromDispatch({
          status: effectiveStatus,
          outcome: requested.outcome,
          activityId: fence.activityId,
          decidedAt,
          reportedOutcome: reportedActivity?.reportedOutcome,
        });
        completion = await this.dependencies.completePersonaActivityWithinRuntimeLock({
          ...fence,
          status: effectiveStatus,
          outcome: semanticOutcome,
          ...(effectiveStatus === 'completed' || effectiveStatus === 'cancelled'
            ? { outcomeRef: latest.id }
            : { error: requested.error!.message }),
        }, lock);
        assignmentSynchronized = await this.synchronizeAssignedWorkItemWithinRuntimeLock(
          completion.activity,
          lock,
        );
        try {
          await this.dependencies.observeCompletedPersonaActivity(completion);
        } catch (error) {
          // Observability is projection-only and never keeps work from ending.
          log.warn(`Failed to observe terminal Persona Activity ${fence.activityId}:`, error);
        }
        const now = Math.max(
          runtimeClock.now(),
          latest.updatedAt,
          completion.activity.updatedAt,
          completion.activity.completedAt ?? 0,
        );
        const common = {
          ...latest,
          ...(requested.maintenanceResult
            ? { maintenanceResult: requested.maintenanceResult }
            : {}),
          waitingReason: undefined,
          resumePreparationRequired: false,
          resumeSettledAt: latest.resumeRequestedAt ? now : latest.resumeSettledAt,
          lastError: undefined,
          completedAt: completion.activity.completedAt ?? now,
          updatedAt: now,
        };
        if (effectiveStatus === 'cancelled') {
          return this.save({
            ...common,
            state: 'cancelled',
            error: undefined,
          });
        }
        if (effectiveStatus === 'error') {
          return this.save({
            ...common,
            state: 'error',
            outcome: requested.outcome,
            error: requested.error!,
          });
        }
        if (!requested.outcome) {
          throw new PersonaFlowDispatchCorruptionError(
            latest.id,
            'A completed terminal dispatch requires a sanitized outcome.',
          );
        }
        return this.save({
          ...common,
          state: 'completed',
          outcome: requested.outcome,
          error: undefined,
        });
      }),
    )));
    if (completion) {
      if (assignmentSynchronized) {
        await this.recordBehaviorOutcome(completion.activity);
      }
      // Settlement owns the one fallback attempt. On failure the durable row
      // remains unsettled so reconciliation can retry it without replaying work.
      terminal = await this.settleTerminalProjections(
        terminal,
        completion.activity,
        assignmentSynchronized,
      );
      let endLearning: (() => Promise<unknown>) | undefined;
      try {
        // The source terminal commit is saved: what the work teaches comes after it.
        endLearning = await this.inWorkspace(() => learnFromEndedWork(completion!.activity));
      } catch (error) {
        log.warn(`Deferred Behavior maintenance admission for ${fence.activityId}:`, error);
      }
      // Reconcile unconditionally for this Persona: previously active runs would
      // otherwise stay stranded until the next process start.
      void this.inWorkspace(async () => {
        await endLearning?.();
        await reconcileBehaviorMaintenanceRuns(completion!.activity.personaId);
      }).catch((error) => {
        log.warn(`Deferred Behavior maintenance diagnosis for ${fence.activityId}:`, error);
      });
    }
    return terminal;
  }

  private async completeCancellation(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
  ): Promise<void> {
    await this.commitTerminal(record, fence, { status: 'cancelled' });
  }

  private async yieldForInterruption(
    record: PersonaFlowDispatchRecord,
    fence: PersonaLeaseFence,
  ): Promise<boolean> {
    let cancellation: PersonaFlowDispatchRecord | undefined;
    let yielded = false;
    let waitingRecord: PersonaFlowDispatchRecord;
    try {
      waitingRecord = await this.inWorkspace(() => withPersonaRuntimeLock(
        record.personaId,
        async (lock) => {
          const latest = (await this.get(record.id)) ?? record;
          if (isTerminalDispatch(latest.state)) return latest;
          if (latest.cancellationRequestedAt) {
            cancellation = latest;
            return latest;
          }
          await this.dependencies.yieldPersonaActivityForInterruptionWithinRuntimeLock(fence, lock);
          yielded = true;
          const now = Math.max(runtimeClock.now(), latest.updatedAt);
          return this.save({
            ...latest,
            state: 'waiting',
            waitingReason: 'interrupted',
            resumePreparationRequired: false,
            resumeSettledAt: latest.resumeRequestedAt ? now : latest.resumeSettledAt,
            error: undefined,
            lastError: undefined,
            completedAt: undefined,
            updatedAt: now,
          });
        },
      ));
    } catch {
      await this.saveTerminalError(record, leaseLostDispatchError());
      return false;
    }
    if (cancellation) {
      await this.completeCancellation(cancellation, fence);
      return false;
    }
    if (!yielded || isTerminalDispatch(waitingRecord.state)) return false;
    try {
      await this.inWorkspace(() => this.dependencies.observeYieldedPersonaActivity(fence));
    } catch (error) {
      log.warn(`Failed to observe yielded Persona Activity ${fence.activityId}:`, error);
    }
    return true;
  }

  private sanitizedOutcome(
    result: FlowRunResult,
    record: PersonaFlowDispatchRecord,
  ): PersonaFlowDispatchOutcome {
    if (!record.activityId || !record.behaviorRevisionId) {
      throw new PersonaFlowDispatchCorruptionError(
        record.id,
        'Cannot persist an attributed outcome before Activity pinning.',
      );
    }
    return DispatchOutcomeSchema.parse({
      status: result.status,
      ...(result.conversationId ? { conversationId: result.conversationId } : {}),
      ...(result.runId ? { runId: result.runId } : {}),
      ...(result.outputText
        ? { outputText: sanitizeText(result.outputText, DISPATCH_OUTPUT_MAX_CHARS, '') }
        : {}),
      ...(result.finalAction
        ? { finalAction: sanitizeText(result.finalAction, 512, '') }
        : {}),
      personaId: record.personaId,
      activityId: record.activityId,
      behaviorRevisionId: record.behaviorRevisionId,
    }) as PersonaFlowDispatchOutcome;
  }

  /** 'later' when the AI could not read a part and the pause before the next try is not over. */
  private async ensurePostActivityMaintenance(
    after: PersonaFlowDispatchRecord,
    saveWithIt?: () => Promise<void>,
  ): Promise<PersonaFlowDispatchRecord | 'later' | null> {
    const continues = after.admission.kind === 'maintenance';
    const failed = continues && after.state === 'error';
    if ((after.state !== 'completed' && !failed) || !after.activityId || !after.completedAt) return null;
    const conversationId = continues ? after.maintenancePlan?.read?.conversationId : conversationOfDispatch(after);
    if (continues && !conversationId) return null;
    const later = (at: number) => {
      this.work.upkeepPauses.set(after.id, at);
      this.scheduleWake(after.personaId, at);
      return 'later' as const;
    };
    const pausedUntil = this.work.upkeepPauses.get(after.id) ?? 0;
    if (pausedUntil > runtimeClock.now()) return later(pausedUntil);
    this.work.upkeepPauses.delete(after.id);
    const idempotencyKey = `post-activity-maintenance:${after.id}`;
    const existing = await this.get(personaFlowDispatchId(
      after.personaId, idempotencyKey, this.workspaceId,
    ));
    if (existing) {
      if (
        existing.personaId !== after.personaId
        || existing.admission.kind !== 'maintenance'
        || existing.admission.source.kind !== 'maintenance'
        || (!continues && existing.admission.source.sourceId !== after.activityId)
      ) {
        throw new PersonaFlowDispatchCorruptionError(existing.id, 'Post-Activity maintenance has mismatched source identity.');
      }
      // The original envelope already freezes the maintenance evidence. Do not
      // rebuild it from potentially changed/compacted conversation history on
      // every pump. Still repair an admission interrupted before mailbox save.
      // Compaction deliberately removes routingDecision from terminal records.
      // Their completion is already durable; never re-admit them as new work.
      const placed = await this.inWorkspace(() => this.withoutLostPlace(existing));
      return isTerminalDispatch(placed.state) || (placed.mailboxItemId && placed.routingDecision)
        ? existing
        : (await this.route(existing)).dispatch;
    }
    const persona = await this.inWorkspace(() => this.dependencies.getPersona(after.personaId));
    if (!persona || persona.autonomyLevel === 'locked') return null;
    const candidateLimit = after.memoryCandidateLimit ?? 0;
    if (candidateLimit === 0) return null;
    // One run reads a chat at a time. When it ends, it asks here again for what is still unread.
    const upkeep = conversationId ? upkeepOfConversation(conversationId, await listDispatchRecords(
      this.workspaceId, () => dispatchesOfUpkeep(after.personaId, conversationId),
    )) : undefined;
    if (upkeep?.underWay || (failed && upkeep?.lastFailure?.id !== after.id)) return null;
    const pause = failed && upkeep!.tryAgainAt > runtimeClock.now();
    if (pause && !upkeep!.progress.passOver) return later(upkeep!.tryAgainAt);
    const source = continues ? upkeep?.newestWork : after;
    if (!source) return null;
    const plan = await this.inWorkspace(() => buildMemoryMaintenancePlan({
      sourceDispatchId: source.id,
      sourceActivityId: source.activityId!,
      sourceKind: source.admission.source.kind,
      conversationId,
      personaId: source.personaId,
      upkeep: upkeep?.progress,
      fallbackOutput: continues ? undefined : source.outcome?.outputText,
      candidateLimit,
      completedAt: source.completedAt,
    }));
    if (!plan) return null;
    if (pause && !plan.read?.passedOver) return later(upkeep!.tryAgainAt);
    const notes = await this.inWorkspace(() => notesForUpkeep(source.personaId, plan, conversationId));
    const prompt = renderMemoryMaintenancePrompt(plan, notes);
    const submission = await this.submit({
      workspaceId: this.workspaceId,
      personaId: source.personaId,
      idempotencyKey,
      kind: 'maintenance',
      priority: 'low',
      source: {
        kind: 'maintenance',
        sourceId: plan.sourceActivityId,
        idempotencyKey,
      },
      behaviorSlotKey: MEMORY_UPKEEP_ROLE,
      relationKey: `activity:${source.activityId}:maintenance`,
      summary: `Review completed Activity ${source.activityId} for durable memory candidates.`,
      flowInput: {
        source: 'internal',
        mode: 'conversation',
        title: 'Post-Activity memory maintenance',
        requireApproval: false,
        onApprovalRequired: 'pause',
        messages: [{
          id: stableEnduringAgentId('message', {
            dispatchId: after.id,
            purpose: 'maintenance-evidence',
          }),
          role: 'user',
          content: prompt,
          timestamp: after.completedAt,
        }],
      },
      maintenancePlan: planForRecord(plan),
    }, { startPump: false }, saveWithIt);
    if (failed || !this.work.pumps.has(after.personaId)) this.scheduleWake(after.personaId, runtimeClock.now());
    return submission.dispatch;
  }

  private async settleTerminalProjections(
    source: PersonaFlowDispatchRecord,
    knownActivity?: PersonaActivity,
    assignmentSynchronized = false,
  ): Promise<PersonaFlowDispatchRecord> {
    if (!isTerminalDispatch(source.state) || source.terminalProjectionsSettledAt !== undefined) {
      return source;
    }

    let activity = knownActivity;
    if (source.activityId && !activity) {
      activity = await this.inWorkspace(() => (
        this.dependencies.getPersonaActivity(source.personaId, source.activityId!)
      )) ?? undefined;
    }
    if (source.activityId && !activity) return source;

    let taskProjectionSettled = assignmentSynchronized;
    if (activity && !taskProjectionSettled) {
      taskProjectionSettled = await this.synchronizeAssignedWorkItem(activity);
    }
    if (source.activityId && !taskProjectionSettled) return source;

    let settled: PersonaFlowDispatchRecord | undefined;
    const settle = async () => {
      const latest = (await this.get(source.id)) ?? source;
      if (!isTerminalDispatch(latest.state) || latest.terminalProjectionsSettledAt !== undefined) {
        return latest;
      }
      const settledAt = Math.max(runtimeClock.now(), latest.updatedAt, latest.completedAt ?? 0);
      return this.save({
        ...latest,
        terminalProjectionsSettledAt: settledAt,
        updatedAt: settledAt,
      });
    };
    try {
      if (await this.ensurePostActivityMaintenance(source, async () => { settled = await settle(); }) === 'later') return source;
    } catch (error) {
      log.warn(`Deferred post-Activity maintenance for ${source.id}:`, error);
      return source;
    }

    try {
      return settled ?? await this.inWorkspace(() => withPersonaRuntimeLock(source.personaId, settle));
    } catch (error) {
      log.warn(`Could not persist terminal projection settlement for ${source.id}:`, error);
      return source;
    }
  }

  private async executeClaim(claim: PersonaActivityClaim, control: PumpControl): Promise<boolean> {
    const payloadRef = claim.mailboxItem.payloadRef;
    // MeetingEngine and future Persona runtimes own their own payload formats.
    // The generic Flow pump may win the shared lease race, but it must yield
    // untouched work that is not explicitly addressed to this dispatcher.
    if (!payloadRef?.startsWith('dispatch_')) {
      try {
        await this.inWorkspace(() => this.dependencies.releasePersonaActivityLease(
          fenceForClaim(claim),
        ));
      } catch {
        // A lost fence remains runtime-owned; never turn foreign work into a
        // dispatcher error and never retry it here.
      }
      return false;
    }
    let record: PersonaFlowDispatchRecord;
    try {
      if (!payloadRef) throw new Error('Mailbox item has no payloadRef.');
      record = await this.get(payloadRef) as PersonaFlowDispatchRecord;
      if (!record) throw new Error('Dispatch payload does not exist.');
      if (!record.mailboxItemId) record = await this.notePlaceInMailbox(record, claim.mailboxItem.id);
      if (!record.flowInput) throw new Error('Dispatch payload has no Flow input.');
    } catch (error) {
      await this.failClaimWithoutPayload(claim, error);
      return true;
    }

    if (isTerminalDispatch(record.state)) {
      try {
        const completion = await this.inWorkspace(() => this.dependencies.completePersonaActivity({
          ...fenceForClaim(claim),
          status: record.state === 'completed'
            ? 'completed'
            : record.state === 'cancelled'
              ? 'cancelled'
              : 'error',
          ...(record.state === 'completed' ? { outcomeRef: record.id } : {}),
          ...(record.state === 'error'
            ? { error: record.error?.message ?? 'Dispatch already failed.' }
            : {}),
        }));
        await this.synchronizeAssignedWorkItem(completion.activity);
      } catch {
        // Never replay a terminal dispatch merely to repair a stale mailbox
        // projection. The runtime will reconcile the authoritative lease.
        return false;
      }
      return true;
    }

    let revision: BehaviorRevision | null = null;
    try {
      if (!claim.activity.behaviorRevisionId) {
        throw new Error('Claimed Activity has no Behavior revision pin.');
      }
      revision = await this.inWorkspace(() => this.dependencies.getBehaviorRevision(
        claim.activity.behaviorRevisionId!,
      ));
      if (!revision) throw new Error('Pinned Behavior revision no longer exists.');
      this.validateClaim(claim, record, revision);
    } catch (error) {
      await this.failClaimWithoutPayload(claim, error);
      return true;
    }

    let instructionContext: PersonaInstructionContext | undefined;
    let coreAppRefs = claim.activity.coreAppRefs ?? [];
    let memoryCandidateLimit = record.memoryCandidateLimit;
    try {
      if (claim.activity.instructionContext) {
        // The Activity is the authoritative immutable resume source. Dispatch
        // envelopes remain a compatibility mirror for records created earlier.
        instructionContext = assertActivityInstructionContextMatchesClaim(
          record,
          claim,
          revision,
        );
      } else if (record.instructionContext) {
        instructionContext = assertInstructionContextMatchesClaim(record, claim, revision);
      } else if (record.startedAt === undefined) {
        // Resolve mutable Persona metadata exactly once, before the first run.
        // A started legacy record without this field remains context-free: do
        // not guess historical identity/mission data during resume or recovery.
        const persona = await this.inWorkspace(() => this.dependencies.getPersona(record.personaId));
        if (!persona) throw new Error('Persona no longer exists.');
        coreAppRefs = claim.activity.kind === 'maintenance'
          ? []
          : await this.inWorkspace(() => (
              this.dependencies.snapshotPersonaCoreAppRefs(persona.id, persona)
            ));
        const roleVersion = await this.inWorkspace(() => this.dependencies.getRoleVersion(
          persona.roleVersionId,
        ));
        if (!roleVersion) throw new Error('Persona-pinned Role version no longer exists.');
        memoryCandidateLimit = roleVersion.behaviorSlots.some((slot) => slot.key === MEMORY_UPKEEP_ROLE)
          ? roleVersion.defaults?.memory?.candidateLimitPerActivity ?? 3
          : 0;
        instructionContext = buildPersonaInstructionContext({
          persona,
          roleVersion,
          revision,
          activityId: claim.activity.id,
          coreMemoryItems: await this.inWorkspace(() => this.dependencies.getCoreMemory(persona.id)),
        });
      }
    } catch (error) {
      await this.failClaimWithoutPayload(claim, error);
      return true;
    }

    const fence = fenceForClaim(claim);
    const startedBefore = record.startedAt !== undefined;
    const conversationId = record.flowInput.conversationId ?? randomUUID();
    const runId = record.flowInput.runId ?? randomUUID();
    const flowInput = cloneSerializableFlowInput({
      ...record.flowInput,
      conversationId,
      runId,
    });
    const meetingId = flowInput.meetingParticipant
      && typeof flowInput.meetingParticipant === 'object'
      && 'meetingId' in flowInput.meetingParticipant
      && typeof flowInput.meetingParticipant.meetingId === 'string'
      ? flowInput.meetingParticipant.meetingId
      : undefined;

    const [asked] = (flowInput.messages ?? []) as FlujoChatMessage[];
    if (!startedBefore && asked && claim.activity.kind === 'interactive_chat') {
      const { isStillAsked } = await import('@/backend/execution/flow/chatDelivery');
      if (!await this.inWorkspace(() => isStillAsked(record.personaId, conversationId, asked))) {
        await this.requestCancellation(record, 'Somebody else answers in this chat now.');
        control.rerunRequested = true;
      }
    }

    const abortController = new AbortController();
    let failedAt: 'snapshot' | 'references' | undefined;
    const noteWhatItWorksOn = async (lock: PersonaRuntimeLock) => {
      failedAt = 'snapshot';
      if (instructionContext) {
        await this.dependencies.persistPersonaActivitySnapshot({
          ...fence,
          ...createPersonaActivitySnapshot({
            activity: claim.activity,
            revision: revision!,
            context: instructionContext,
            coreAppRefs,
            ...(claim.mailboxItem.payloadRef
              ? { entryPointPayloadRef: claim.mailboxItem.payloadRef }
              : {}),
          }),
        }, lock);
      }
      failedAt = 'references';
      await this.dependencies.updatePersonaActivityReferences({
        ...fence,
        conversationId,
        runId,
        ...(meetingId ? { meetingId } : {}),
      }, lock);
      failedAt = undefined;
    };
    const letGo = noteLeaseAtWork(fence.leaseId);
    const runningTransition = await this.untilStored(record, () => this.enterRunning(
      record,
      (latest) => ({
        ...latest,
        state: 'running',
        waitingReason: undefined,
        flowInput,
        activityId: claim.activity.id,
        behaviorRevisionId: revision.id,
        instructionContext: latest.instructionContext ?? (
          latest.startedAt === undefined ? instructionContext : undefined
        ),
        memoryCandidateLimit: latest.memoryCandidateLimit ?? (
          latest.startedAt === undefined ? memoryCandidateLimit : undefined
        ),
        error: undefined,
        lastError: undefined,
        startedAt: latest.startedAt ?? runtimeClock.now(),
        updatedAt: Math.max(runtimeClock.now(), latest.updatedAt),
        completedAt: undefined,
      }),
      { control, abortController },
      noteWhatItWorksOn,
    )).catch(async (error: unknown) => {
      if (failedAt === 'snapshot') await this.failClaimWithoutPayload(claim, error);
      else if (failedAt === 'references') await this.saveTerminalError(record, leaseLostDispatchError());
      else throw error;
      return undefined;
    }).finally(letGo);
    if (!runningTransition) return failedAt === 'snapshot';
    record = runningTransition.record;
    if (!runningTransition.entered) {
      if (record.cancellationRequestedAt && !isTerminalDispatch(record.state)) {
        await this.completeCancellation(record, fence);
      }
      return false;
    }
    if (claim.activity.instructionContext) {
      instructionContext = assertActivityInstructionContextMatchesClaim(record, claim, revision);
      if (
        record.instructionContext
        && canonicalJson(record.instructionContext) !== canonicalJson(instructionContext)
      ) {
        await this.failClaimWithoutPayload(
          claim,
          new PersonaFlowDispatchCorruptionError(
            record.id,
            'Dispatch context does not match the authoritative Activity Core snapshot.',
          ),
        );
        return true;
      }
    } else if (record.instructionContext) {
      // First execution mirrors the context written to the Activity into the
      // private dispatch envelope for older recovery tooling.
      instructionContext = assertInstructionContextMatchesClaim(record, claim, revision);
    } else {
      instructionContext = undefined;
    }
    if (control.cancelRequested) abortController.abort();
    const heartbeat = this.beginHeartbeat(fence, record.id, abortController);
    let maintenanceCommitResult: MemoryMaintenanceResult | undefined;
    let maintenanceCommitPromise: Promise<MemoryMaintenanceResult> | undefined;
    const maintenanceProposalResults: MemoryMaintenanceResult[] = [];
    const maintenanceCreatedIds = new Set<string>();
    let maintenanceProposalChain: Promise<void> = Promise.resolve();
    try {
    if (await this.interruptionRequested(fence)) {
      abortController.abort();
      await heartbeat.stop();
      control.activeAbort = undefined;
      control.activeDispatchId = undefined;
      return this.yieldForInterruption(record, fence);
    }
    const authority: FlowExecutionAuthority = {
      signal: abortController.signal,
      assertCurrent: async () => {
        if (heartbeat.lost()) throw new Error('Persona execution authority was lost.');
        await this.inWorkspace(async () => {
          await this.dependencies.assertPersonaActivityLease(fence);
          await this.assertGoalDispatchCurrent(record, false);
        });
      },
      authorizePersonaCoreMcp: async (serverName, nodeId) => {
        if (!isPersonaCoreAppNodeId(nodeId)) return;
        if (heartbeat.lost()) throw new Error('Persona execution authority was lost.');
        await this.inWorkspace(async () => {
          await this.dependencies.assertPersonaActivityLease(fence);
          await this.assertGoalDispatchCurrent(record, false);
          await authorizePersonaCoreAppAccess(record.personaId, coreAppRefs, serverName, record.startedAt);
        });
      },
      commitWhileCurrent: <T>(task: () => Promise<T>) => this.inWorkspace(() => (
        this.dependencies.commitWithPersonaActivityLease(fence, async () => {
          await this.assertGoalDispatchCurrent(record, false);
          return task();
        })
      )),
      commitPersonaMutation: <T>(task: Parameters<typeof commitPersonaActivityMutation<T>>[1]) => (
        this.inWorkspace(() => commitPersonaActivityMutation(fence, async (context) => {
          await this.assertGoalDispatchCurrent(record, false);
          return task(context);
        }))
      ),
      ...(record.maintenancePlan && claim.activity.kind === 'maintenance' ? {
        commitPersonaMemoryMaintenance: (outputText: string) => {
          maintenanceCommitPromise ??= this.inWorkspace(() => persistMemoryMaintenanceOutput({
            personaId: record.personaId,
            plan: record.maintenancePlan!,
            outputText,
            executionAuthority: authority,
          })).then((committed) => {
            maintenanceCommitResult = committed;
            return committed;
          });
          return maintenanceCommitPromise;
        },
        proposePersonaMemoryMaintenance: (proposal: Record<string, unknown>) => {
          const submission = maintenanceProposalChain.then(async () => {
            let persisted: MemoryMaintenanceResult;
            try {
              persisted = await this.inWorkspace(() => persistMemoryMaintenanceProposal({
                personaId: record.personaId,
                plan: record.maintenancePlan!,
                proposal,
                executionAuthority: authority,
                createdIds: maintenanceCreatedIds,
              }));
            } catch (error) {
              persisted = MemoryMaintenanceResultSchema.parse({
                status: 'rejected',
                proposedCount: 1,
                createdCount: 0,
                rejectedCount: 1,
                created: [],
                issues: [{
                  code: 'persistence_error',
                  path: 'remember',
                  message: error instanceof Error ? error.message : 'The candidate memory could not be stored.',
                }],
              }) as MemoryMaintenanceResult;
            }
            maintenanceProposalResults.push(persisted);
            const [created] = persisted.created;
            const candidate = created ?? persisted.known[0];
            if (persisted.status !== 'saved' || !candidate) {
              return {
                success: false,
                error: renderMemoryMaintenanceConversationMessage(persisted),
              };
            }
            return {
              success: true,
              data: { ...describeProposedMemory(candidate, Boolean(created)), candidate },
            };
          });
          maintenanceProposalChain = submission.then(() => undefined, () => undefined);
          return submission;
        },
      } : {}),
      pollRelatedInputs: () => this.pollRelatedInputs(fence, conversationId),
      acknowledgeRelatedInputs: (messageIds) => this.acknowledgeRelatedInputs(
        fence,
        conversationId,
        messageIds,
      ),
    };

    Object.freeze(authority);
    personaFlowAuthorities.add(authority);
    heldFlowReadRunners.set(authority, <T>(task: (assertCurrent: HeldFlowReadAssertion) => Promise<T>) => (
      this.inWorkspace(async () => {
        const { readWithPersonaActivityLease } = await import('./activityRuntime');
        return readWithPersonaActivityLease(fence, async (reader) => {
          const scope = createHeldReadScope();
          const assertCurrent: HeldFlowReadAssertion = additionalCheck => scope.run(async () => {
            abortController.signal.throwIfAborted();
            if (heartbeat.lost()) throw new Error('Persona execution authority was lost.');
            await reader.assertCurrent();
            scope.assertActive();
            await this.assertGoalDispatchCurrent(record, false);
            scope.assertActive();
            await reader.assertCurrent();
            scope.assertActive();
            abortController.signal.throwIfAborted();
            if (heartbeat.lost()) throw new Error('Persona execution authority was lost.');
            if (additionalCheck) {
              await additionalCheck();
              scope.assertActive();
              await reader.assertCurrent();
              scope.assertActive();
              // The Native guard awaited independently of the dispatch goal.
              // Re-read that goal after it returns; a fresh lease alone cannot
              // detect a goal/dispatch mutation on the separate store chain.
              await this.assertGoalDispatchCurrent(record, false);
              scope.assertActive();
              await reader.assertCurrent();
              scope.assertActive();
            }
            abortController.signal.throwIfAborted();
            if (heartbeat.lost()) throw new Error('Persona execution authority was lost.');
          });
          try {
            await assertCurrent();
            const result = await task(assertCurrent);
            await assertCurrent();
            return result;
          } finally { await scope.close(); }
        });
      })
    ));

    // Approval/debug state mutation must happen under the same freshly claimed
    // authority as the continuation. The callback receives no raw fence. A
    // process restart loses callbacks by design; the durable marker below then
    // yields instead of executing an unprepared continuation.
    const lifecycle = await this.get(record.id);
    if (lifecycle) record = lifecycle;
    if (record.cancellationRequestedAt) abortController.abort();
    const preparation = this.work.resumePreparations.get(record.id);
    const chat = startedBefore && !preparation?.prepare ? await this.inWorkspace(() => loadConversationStateReadOnly(conversationId)) : undefined;
    const waitsForPerson = chat !== undefined && (isWaitingForPerson(chat) || (chat.status === 'awaiting_tool_approval' && Boolean(chat.pendingToolCalls?.length)));
    const waitsForChat = waitsForPerson || (chat !== undefined && isInterruptedRun(chat));
    if (waitsForChat || (record.resumePreparationRequired && (
      !preparation
      || preparation.requestedAt !== record.resumeRequestedAt
      || !preparation.prepare
    ))) {
      await heartbeat.stop();
      control.activeAbort = undefined;
      control.activeDispatchId = undefined;
      return this.rest(record, fence, waitsForPerson ? 'approval' : record.resumeFromWaitingReason, {
        lastError: waitsForChat ? undefined : dispatchError(
          'RESUME_PREPARATION_UNAVAILABLE',
          'The process-local resume preparation was lost before the Activity could be claimed.',
          'Persona resume preparation is no longer available; retry the lifecycle action.',
        ),
      });
    }

    if (preparation?.prepare && preparation.requestedAt === record.resumeRequestedAt) {
      try {
        await authority.assertCurrent();
        const prepare = preparation.prepare;
        const preparationResult = await preparation.withRightsOfCaller(() => prepare({
          dispatch: record,
          executionAuthority: authority,
          installExecutionAuthority(state) { lendExecutionAuthority(state, authority); },
        }));
        await authority.assertCurrent();
        if (preparationResult === 'yield') {
          await heartbeat.stop();
          control.activeAbort = undefined;
          control.activeDispatchId = undefined;
          return this.rest(record, fence, record.resumeFromWaitingReason, { lastError: undefined });
        }
        const preparedRunningTransition = await this.enterRunning(
          record,
          (latest) => ({
            ...latest,
            state: 'running',
            waitingReason: undefined,
            resumePreparationRequired: false,
            lastError: undefined,
            updatedAt: Math.max(runtimeClock.now(), latest.updatedAt),
          }),
        );
        record = preparedRunningTransition.record;
        if (!preparedRunningTransition.entered) {
          await heartbeat.stop();
          control.activeAbort = undefined;
          control.activeDispatchId = undefined;
          if (record.cancellationRequestedAt && !isTerminalDispatch(record.state)) {
            preparation.failure = undefined;
            await this.completeCancellation(record, fence);
          }
          return false;
        }
      } catch (error) {
        preparation.failure = error;
        await heartbeat.stop();
        control.activeAbort = undefined;
        control.activeDispatchId = undefined;
        if (heartbeat.lost()) {
          await this.saveTerminalError(record, leaseLostDispatchError());
          return false;
        }
        if (heartbeat.interrupted()) {
          return this.yieldForInterruption(record, fence);
        }
        const cancellation = await this.get(record.id).catch(() => null);
        if (heartbeat.cancelled() || cancellation?.cancellationRequestedAt) {
          preparation.failure = undefined;
          try {
            await this.completeCancellation(cancellation ?? record, fence);
          } catch {
            await this.saveTerminalError(record, leaseLostDispatchError());
          }
          return false;
        }
        let concurrentCancellation: PersonaFlowDispatchRecord | undefined;
        const waitingRecord = await this.inWorkspace(() => withPersonaRuntimeLock(
          record.personaId,
          async () => {
            const latest = (await this.get(record.id)) ?? record;
            if (latest.cancellationRequestedAt) {
              concurrentCancellation = latest;
              return latest;
            }
            return this.save({
              ...this.waitingForResume(latest, latest.resumeFromWaitingReason),
              lastError: dispatchError(
                'RESUME_PREPARATION_FAILED',
                error,
                'Persona resume preparation failed.',
              ),
            });
          },
        ));
        if (concurrentCancellation) {
          preparation.failure = undefined;
          try {
            await this.completeCancellation(concurrentCancellation, fence);
          } catch {
            await this.saveTerminalError(record, leaseLostDispatchError());
          }
          return false;
        }
        try {
          await this.inWorkspace(() => this.dependencies.releasePersonaActivityLease(fence));
          return true;
        } catch {
          await this.saveTerminalError(waitingRecord, leaseLostDispatchError());
          return false;
        }
      }
    }

    const isPutAside = () => this.inWorkspace(() => isConversationDeleted(conversationId));
    let result: FlowRunResult;
    let maintenanceResult: MemoryMaintenanceResult | undefined;
    const sayWhatWasRemembered = async (): Promise<FlujoChatMessage> => {
      await maintenanceProposalChain;
      // Legacy in-flight snapshots may still invoke the former one-shot
      // captured-output gateway. Current Flows aggregate the outcomes of their
      // schema-bearing remember tool calls instead.
      maintenanceResult = maintenanceCommitResult
        ?? aggregateMemoryMaintenanceResults(maintenanceProposalResults);
      return {
        id: `memory_maintenance_result_${record.id}`,
        role: 'assistant',
        content: renderMemoryMaintenanceConversationMessage(maintenanceResult, record.maintenancePlan!.read),
        timestamp: runtimeClock.now(),
      };
    };
    try {
      await authority.assertCurrent();
      const behaviorPersona = await this.inWorkspace(
        () => this.dependencies.getPersona(record.personaId),
      );
      if (!behaviorPersona) throw new Error('Owning Persona no longer exists.');
      const behaviorToolRegistry = buildBehaviorToolRegistry({
        personaId: behaviorPersona.id,
        behaviors: behaviorPersona.composition?.behaviors ?? [],
        excludeBehaviorId: revision.behaviorId,
      });
      coreAppRefs = await this.inWorkspace(() => appNamesAsNow(coreAppRefs, record.startedAt!));
      const coreFlowDefinition = claim.activity.kind === 'maintenance'
        ? restrictedMaintenanceFlow(revision.flowSnapshot)
        : await this.inWorkspace(async () => this.dependencies.projectPersonaCoreAppsIntoFlow(
            record.personaId,
            coreAppRefs,
            await revisionWithAppNames(revision),
            record.startedAt,
          ));
      const originalInput = {
        personaId: record.personaId, activityId: claim.activity.id, dispatchId: record.id,
        taskId: record.admission.kind === 'assignment' ? record.admission.source.sourceId : undefined,
        revisionId: revision.id, leaseEpoch: sha256(canonicalJson(fence)),
        conversationId, runId, flow: coreFlowDefinition,
      };
      flowAuthorityIdentities.set(authority, Object.freeze({
        workspaceId: this.workspaceId, personaId: originalInput.personaId, activityId: originalInput.activityId,
        dispatchId: originalInput.dispatchId, taskId: originalInput.taskId, revisionId: originalInput.revisionId,
        leaseEpoch: originalInput.leaseEpoch, conversationId, runId, flowDigest: ownerDigest(coreFlowDefinition),
      }));
      await this.inWorkspace(() => bindPersonaNativeOriginalAuthority(authority, originalInput));
      await this.inWorkspace(() => captureOriginalOwnerAuthority(authority, originalInput));
      const asStarter = <T>(run: () => T) => record.startedBy ? continueWorkOf(record, run) : runForAutomationStarter(undefined, run);
      const withRightsOfCaller = preparation?.withRightsOfCaller ?? (<T>(run: () => T) => run());
      result = await withRightsOfCaller(() => this.inWorkspace(() => runForLinkedMachine(record.linkedMachine, () => asStarter(() => runOriginalOwnerNativeFlow({
        ...flowInput,
        // Persona Apps are projected only into this Activity-local Core clone.
        // The persisted Core revision and generic Behavior Flow remain unchanged.
        flowDefinition: coreFlowDefinition,
        abortSignal: abortController.signal,
        executionAuthority: authority,
        ...(claim.activity.kind !== 'maintenance' && coreAppRefs.length > 0
          ? { personaCoreAppRefs: [...coreAppRefs] }
          : {}),
        behaviorToolRegistry,
        ...(record.maintenancePlan && claim.activity.kind === 'maintenance' ? { lastWord: sayWhatWasRemembered } : {}),
        personaAttribution: {
          personaId: record.personaId,
          activityId: record.activityId,
          behaviorRevisionId: record.behaviorRevisionId,
        },
        ...(instructionContext
          ? { personaInstructionContext: structuredClone(instructionContext) }
          : {}),
      },input => this.dependencies.runFlow(input))))));
      if (maintenanceResult) {
        const maintenanceLog = {
          dispatchId: record.id,
          activityId: record.activityId,
          status: maintenanceResult.status,
          proposedCount: maintenanceResult.proposedCount,
          createdCount: maintenanceResult.createdCount,
          rejectedCount: maintenanceResult.rejectedCount,
          issues: maintenanceResult.issues.map((issue) => ({
            code: issue.code,
            path: issue.path,
          })),
        };
        if (
          maintenanceResult.status === 'invalid_output'
          || maintenanceResult.status === 'rejected'
        ) {
          log.warn('Memory maintenance completed without saving its proposals.', maintenanceLog);
        } else {
          log.info('Memory maintenance persistence completed.', maintenanceLog);
        }
      }
      await heartbeat.stop();
      control.activeAbort = undefined;
      control.activeDispatchId = undefined;
      if (heartbeat.lost()) {
        await this.saveTerminalError(record, leaseLostDispatchError());
        return false;
      }
      if (heartbeat.interrupted()) {
        return this.yieldForInterruption(record, fence);
      }
      const latest = await this.get(record.id).catch(() => null);
      if (control.cancelRequested || heartbeat.cancelled() || latest?.cancellationRequestedAt) {
        await this.completeCancellation(latest ?? record, fence);
        return false;
      }
      if (isPutAside()) return this.rest(record, fence, 'running');
      await authority.assertCurrent();
    } catch (error) {
      await heartbeat.stop();
      control.activeAbort = undefined;
      control.activeDispatchId = undefined;
      if (heartbeat.lost()) {
        await this.saveTerminalError(record, leaseLostDispatchError());
        return false;
      }
      if (heartbeat.interrupted()) {
        return this.yieldForInterruption(record, fence);
      }
      const latest = await this.get(record.id).catch(() => null);
      if (control.cancelRequested || heartbeat.cancelled() || latest?.cancellationRequestedAt) {
        try {
          await this.completeCancellation(latest ?? record, fence);
        } catch {
          await this.saveTerminalError(record, leaseLostDispatchError());
        }
        return false;
      }
      if (isPutAside()) return this.rest(record, fence, 'running');
      const failure = dispatchError(error instanceof OriginalOwnerError && error.code === OWNER_ACCOUNT_MISSING
        ? OWNER_ACCOUNT_MISSING : 'FLOW_EXECUTION_FAILED', error, 'Persona Flow execution failed.');
      try {
        await this.commitTerminal(record, fence, {
          status: 'error',
          error: failure,
        });
      } catch {
        await this.saveTerminalError(record, leaseLostDispatchError());
      }
      return false;
    }

    const outcome = this.sanitizedOutcome(result, record);
    if (
      result.status === 'awaiting_tool_approval'
      || result.status === 'paused_debug'
      || result.status === 'running'
    ) {
      await chatSaved(result.conversationId);
      const waitingReason = result.status === 'awaiting_tool_approval'
        ? 'approval'
        : result.status === 'paused_debug'
          ? 'debug'
          : 'running';
      return this.rest(record, fence, waitingReason, { outcome });
    }

    if (result.status === 'error') {
      const failure = dispatchError(
        'FLOW_RESULT_ERROR',
        result.error?.message ?? result.outputText,
        'Persona Flow returned an error.',
      );
      try {
        await this.commitTerminal(record, fence, {
          status: 'error',
          outcome,
          error: failure,
        });
      } catch {
        await this.saveTerminalError(record, leaseLostDispatchError());
        return false;
      }
      return true;
    }

    try {
      await this.commitTerminal(record, fence, {
        status: 'completed',
        outcome,
        ...(maintenanceResult ? { maintenanceResult } : {}),
      });
    } catch {
      await this.saveTerminalError(record, leaseLostDispatchError());
      return false;
    }
    return true;
    } finally {
      this.clearBusyNotice(record.id, true);
      await heartbeat.end();
      if (control.activeAbort === abortController) {
        control.activeAbort = undefined;
        control.activeDispatchId = undefined;
      }
    }
  }

  private async hasDurableRelatedMessage(
    record: PersonaFlowDispatchRecord,
    target: PersonaActivity | null,
  ): Promise<boolean> {
    const conversationId = target?.conversationId ?? record.flowInput?.conversationId;
    if (!conversationId) return false;
    const matches = (events: Awaited<ReturnType<typeof readConversationLog>>) => Boolean(events?.some((event) => (
      event.type === 'message' && event.message.id === record.id
    )));
    return this.inWorkspace(async () => {
      // Preserve injected readers; the production reader retains admission through inspection.
      if (this.dependencies.readConversationLog === readConversationLog) {
        return withConversationLogEvents(conversationId, async events => matches(events));
      }
      return matches(await this.dependencies.readConversationLog(conversationId));
    });
  }

  /**
   * Repair the two durable boundaries of related-input delivery:
   *
   * 1. delivered mailbox + nonterminal dispatch means the process stopped
   *    after ACK and before saving the private completion projection;
   * 2. a stable message id in the transcript + a runtime-requeued mailbox item
   *    means the process stopped after transcript append and before ACK.
   */
  private async reconcileRelatedDelivery(
    record: PersonaFlowDispatchRecord,
  ): Promise<PersonaFlowDispatchRecord> {
    if (
      record.state !== 'waiting'
      || record.waitingReason !== 'delivery'
      || !record.mailboxItemId
      || !record.targetActivityId
    ) return record;
    const item = await this.inWorkspace(() => (
      this.dependencies.getPersonaMailboxItem(record.personaId, record.mailboxItemId!)
    ));
    if (!item) return record;
    if (item.personaId !== record.personaId || item.payloadRef !== record.id) {
      return this.saveTerminalError(
        record,
        dispatchError(
          'DELIVERY_PAYLOAD_INVALID',
          'The routed mailbox item no longer references its dispatch payload.',
          'The routed Persona input is corrupt.',
        ),
      );
    }
    const target = await this.inWorkspace(() => (
      this.dependencies.getPersonaActivity(record.personaId, record.targetActivityId!)
    ));
    const conversationId = target?.conversationId ?? record.flowInput?.conversationId;
    if (item.deliveryStatus === 'delivered') {
      await this.inWorkspace(() => this.completeRelatedDispatch(
        record,
        item,
        conversationId,
      ));
      return (await this.get(record.id)) ?? record;
    }

    const messageIsDurable = await this.hasDurableRelatedMessage(record, target);
    if (!messageIsDurable && item.status === 'rejected') {
      if (record.cancellationRequestedAt) {
        await this.inWorkspace(() => this.completeRelatedDispatch(
          record,
          item,
          conversationId,
        ));
        return (await this.get(record.id)) ?? record;
      }
      return this.saveTerminalError(
        record,
        dispatchError(
          'DELIVERY_UNSUPPORTED',
          'The fenced target rejected an unsupported routed input.',
          'Routed input cannot be delivered to the active Flow.',
        ),
      );
    }
    if (!messageIsDurable) return record;

    // Terminal/expired Activity reconciliation returns an unacknowledged input
    // to the queue. Once its stable id is already in the transcript it must be
    // rejected before the dispatcher can claim it as a second Activity.
    let repairedItem = item;
    if (item.status === 'queued') {
      repairedItem = await this.inWorkspace(() => (
        this.dependencies.cancelPersonaMailboxItem({
          personaId: record.personaId,
          mailboxItemId: item.id,
        })
      ));
    }
    if (repairedItem.status !== 'rejected' && repairedItem.status !== 'completed') {
      return record;
    }
    await this.inWorkspace(() => this.completeRelatedDispatch(
      record,
      repairedItem,
      conversationId,
    ));
    return (await this.get(record.id)) ?? record;
  }

  private async reconcileRecord(record: PersonaFlowDispatchRecord): Promise<PersonaFlowDispatchRecord> {
    if (isTerminalDispatch(record.state)) {
      this.clearBusyNotice(record.id, true);
      return this.settleTerminalProjections(record);
    }
    if (record.state === 'queued' && !record.activityId && !record.cancellationRequestedAt) {
      this.noteBusyState(record);
      return record;
    }
    if (record.state === 'waiting' && record.waitingReason === 'delivery') {
      const repaired = await this.reconcileRelatedDelivery(record);
      if (isTerminalDispatch(repaired.state) || repaired.waitingReason === 'delivery') {
        this.noteBusyState(repaired);
        return repaired;
      }
      record = repaired;
    }
    const reconciled = await this.inWorkspace(() => withPersonaRuntimeLock(
      record.personaId,
      async (lock) => {
      const current = (await this.get(record.id)) ?? record;
      if (isTerminalDispatch(current.state)) return current;
      // Delivery repair owns this lifecycle until it has an authoritative
      // mailbox boundary to project.
      if (current.state === 'waiting' && current.waitingReason === 'delivery') return current;
      if (current.cancellationRequestedAt) {
        const ended = await this.endUnclaimedWithinRuntimeLock(current, lock);
        if (isTerminalDispatch(ended.state)) return ended;
      }
      if (!current.activityId) return current;
      const activity = await this.dependencies.getPersonaActivity(current.personaId, current.activityId);
      if (!activity || activity.personaId !== current.personaId) {
        if (current.state === 'running') {
          return this.saveTerminalErrorWithinRuntimeLock(
            current,
            dispatchError(
              'ACTIVITY_MISSING',
              'The dispatch Activity is missing after restart.',
              'The dispatch Activity is missing after restart.',
            ),
            lock,
          );
        }
        return current;
      }
      const goesOnNow = current.state === 'queued' && current.resumeRequestedAt !== undefined && current.resumeSettledAt === undefined;
      if (goesOnNow && activity.status === 'waiting') return current;
      if (activity.status === 'waiting') {
        const waitingReason = activity.interruptionRequestedByMailboxItemId
          ? 'interrupted'
          : current.waitingReason ?? 'running';
        if (current.state !== 'waiting' || current.waitingReason !== waitingReason) {
          return this.save({
            ...current,
            state: 'waiting',
            waitingReason,
            updatedAt: Math.max(runtimeClock.now(), current.updatedAt, activity.updatedAt),
          });
        }
        return current;
      }
      if (activity.status === 'error') {
        if (current.cancellationRequestedAt) {
          const now = Math.max(runtimeClock.now(), current.updatedAt, activity.updatedAt);
          return this.save({
            ...current,
            state: 'error',
            waitingReason: undefined,
            resumePreparationRequired: false,
            resumeSettledAt: current.resumeRequestedAt ? now : current.resumeSettledAt,
            error: dispatchError(
              'ACTIVITY_ERROR',
              activity.error ?? 'Persona Activity ended with an error.',
              'Persona Activity ended with an error.',
            ),
            lastError: undefined,
            completedAt: activity.completedAt ?? now,
            updatedAt: now,
          });
        }
        return this.saveTerminalErrorWithinRuntimeLock(
          current,
          dispatchError(
            'ACTIVITY_ERROR',
            activity.error ?? 'Persona Activity ended with an error.',
            'Persona Activity ended with an error.',
          ),
          lock,
        );
      }
      if (activity.status === 'cancelled') {
        const now = Math.max(runtimeClock.now(), current.updatedAt, activity.updatedAt);
        return this.save({
          ...current,
          state: 'cancelled',
          waitingReason: undefined,
          error: undefined,
          lastError: undefined,
          updatedAt: now,
          completedAt: activity.completedAt ?? now,
        });
      }
      if (activity.status === 'completed') {
        const now = Math.max(runtimeClock.now(), current.updatedAt, activity.updatedAt);
        const revisionId = current.behaviorRevisionId ?? activity.behaviorRevisionId;
        return this.save({
          ...current,
          state: 'completed',
          waitingReason: undefined,
          ...(current.outcome
            ? { outcome: current.outcome }
            : revisionId
              ? {
                  outcome: {
                    status: 'completed' as const,
                    ...(activity.conversationId ? { conversationId: activity.conversationId } : {}),
                    ...(activity.runId ? { runId: activity.runId } : {}),
                    personaId: current.personaId,
                    activityId: activity.id,
                    behaviorRevisionId: revisionId,
                  },
                }
              : {}),
          error: undefined,
          lastError: undefined,
          updatedAt: now,
          completedAt: activity.completedAt ?? now,
        });
      }
      return current;
      },
    ));
    this.noteBusyState(reconciled);
    if (isTerminalDispatch(reconciled.state)) {
      return this.settleTerminalProjections(reconciled);
    }
    if (reconciled.activityId) {
      const activity = await this.inWorkspace(() => (
        this.dependencies.getPersonaActivity(reconciled.personaId, reconciled.activityId!)
      ));
      if (activity) await this.synchronizeAssignedWorkItem(activity);
    }
    return reconciled;
  }

  /** Returns whether it got to the end of them. */
  private async reconcilePersonaDispatches(
    personaId: string,
    control: PumpControl,
  ): Promise<boolean> {
    const records = await this.inWorkspace(() => (
      listPersonaFlowDispatchRecordsForReconciliation(personaId)
    ));
    for (const candidate of records) {
      if (control.cancelRequested || this.work.quiescedPersonas.has(personaId)) return false;
      await this.reconcileRecord(candidate);
    }
    return true;
  }

  private async drain(personaId: string, control: PumpControl): Promise<void> {
    if (control.cancelRequested || this.work.quiescedPersonas.has(personaId)) return;
    // Reconcile the durable history once per pump. Claims and executeClaim both
    // commit their own authoritative state transitions, so rescanning every
    // terminal dispatch before every claim only adds quadratic work as history
    // grows without strengthening recovery or fencing guarantees.
    if (!await this.reconcilePersonaDispatches(personaId, control)) return;

    for (;;) {
      if (control.cancelRequested || this.work.quiescedPersonas.has(personaId)) return;
      // Multi-user mode (#574): queued work waits while the workspace owner is
      // turned off and is looked at again later, so it resumes by itself.
      if ((await backgroundWorkPause(this.workspaceId)).paused) {
        this.takeBackPersonaBusyNotices(personaId);
        this.scheduleWake(personaId, runtimeClock.now() + BACKGROUND_PAUSE_RETRY_MS);
        return;
      }
      let claim: PersonaActivityClaim | null;
      try {
        claim = await this.inWorkspace(() => this.dependencies.claimNextPersonaActivity({
          personaId,
          ttlMs: this.leaseTtlMs,
        }));
      } catch (error) {
        if (
          error instanceof PersonaBusyError
          || (typeof error === 'object' && error !== null && 'code' in error
            && error.code === 'PERSONA_BUSY')
        ) {
          const expiresAt = typeof error === 'object' && error !== null && 'expiresAt' in error
            && typeof error.expiresAt === 'number'
            ? error.expiresAt
            : runtimeClock.now() + this.leaseTtlMs;
          this.wakeWhenFree(personaId, expiresAt);
          return;
        }
        // Turned off or paused: what is asked of it waits, and turning it on starts this again. Deleted: nothing is left to begin.
        if (!(error instanceof PersonaRuntimeUnavailableError || error instanceof PersonaRuntimeNotFoundError)) throw error;
        claim = null;
      }
      if (!claim) {
        this.takeBackPersonaBusyNotices(personaId);
        await this.reconcilePersonaDispatches(personaId, control);
        return;
      }
      if (claim.lease.workspaceId !== this.workspaceId || claim.activity.personaId !== personaId) {
        await this.failClaimWithoutPayload(claim, 'Claim crossed a workspace or Persona boundary.');
        return;
      }
      const continueDraining = await this.executeClaim(claim, control);
      if (!continueDraining) return;
    }
  }

  pump(personaId: string): Promise<void> {
    EnduringAgentIdSchema.parse(personaId);
    if (this.work.quiescedPersonas.has(personaId)) return Promise.resolve();
    const existing = this.work.pumps.get(personaId);
    if (existing) {
      existing.rerunRequested = true;
      const { activeDispatchId } = existing;
      if (activeDispatchId) {
        void this.inWorkspace(async () => this.makeRoom(await this.get(activeDispatchId)))
          .catch((error) => log.warn('Could not look whether a Persona can go on with other work', { personaId, error }));
      }
      return existing.promise;
    }
    const control = {
      promise: Promise.resolve(),
      rerunRequested: false,
      cancelRequested: false,
    } as PumpControl;
    // Each dispatch runs as the work of whoever submitted it, never of whoever first woke the pump.
    const drainAll = () => this.inWorkspace(async () => {
      do {
        control.rerunRequested = false;
        await this.drain(personaId, control);
      } while (control.rerunRequested && !control.cancelRequested);
    });
    control.promise = runForLinkedMachine(undefined, () => (
      currentAccountPrincipal() ? drainAll() : runForAutomationStarter(undefined, drainAll)
    )).finally(() => {
      if (this.work.pumps.get(personaId) === control) this.work.pumps.delete(personaId);
    });
    this.work.pumps.set(personaId, control);
    return control.promise;
  }

  /** Until this work rests or is over, or its Persona does nothing at the moment. What it does afterwards holds up nobody. */
  private async untilItRests(dispatchId: string, pumped: Promise<void>): Promise<void> {
    const pumpEnds = new AbortController();
    const rests = this.until(dispatchId, ({ state }) => state === 'waiting' || isTerminalDispatch(state), { signal: pumpEnds.signal });
    try {
      await Promise.race([pumped, rests]);
    } finally {
      pumpEnds.abort();
      void rests.catch(() => undefined);
    }
  }

  /** The terminal Activity is authoritative before its projections finish. */
  wait(
    dispatchId: string,
    options: WaitForPersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    return this.until(
      dispatchId,
      ({ state, waitingReason, outcome }) => isTerminalDispatch(state)
        || Boolean(
          options.untilAtRest
          && state === 'waiting'
          && waitingReason !== 'interrupted'
          && waitingReason !== 'delivery'
          && outcome !== undefined,
        ),
      options,
    );
  }

  private async until(
    dispatchId: string,
    isReached: (record: PersonaFlowDispatchRecord) => boolean,
    options: WaitForPersonaFlowDispatchOptions = {},
  ): Promise<PersonaFlowDispatchRecord> {
    assertSafeCollectionId(dispatchId);
    const deadline = options.timeoutMs === undefined ? undefined : runtimeClock.now() + options.timeoutMs;
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0)) {
      throw new TypeError('timeoutMs must be a non-negative finite number.');
    }
    for (;;) {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Dispatch wait aborted.');
      const record = await this.get(dispatchId);
      if (!record) throw new Error(`Persona Flow dispatch ${JSON.stringify(dispatchId)} not found.`);
      // Let an in-flight local commit finish its bounded attempt before waking
      // the caller; failed projections remain retryable after that attempt.
      if (isReached(record) && !this.work.commitsUnderWay.has(dispatchId)) return record;
      const remaining = deadline === undefined ? 1_000 : deadline - runtimeClock.now();
      if (remaining <= 0) throw new PersonaFlowDispatchTimeoutError(dispatchId);
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const listeners = this.work.waiters.get(dispatchId) ?? new Set<() => void>();
        const done = () => {
          if (settled) return;
          settled = true;
          timer.clear();
          options.signal?.removeEventListener('abort', aborted);
          listeners.delete(done);
          if (listeners.size === 0) this.work.waiters.delete(dispatchId);
          resolve();
        };
        const aborted = () => {
          if (settled) return;
          settled = true;
          timer.clear();
          listeners.delete(done);
          if (listeners.size === 0) this.work.waiters.delete(dispatchId);
          reject(options.signal?.reason ?? new Error('Dispatch wait aborted.'));
        };
        listeners.add(done);
        this.work.waiters.set(dispatchId, listeners);
        const timer = runtimeClock.setTimer(done, Math.min(remaining, 1_000));
        timer.unref();
        options.signal?.addEventListener('abort', aborted, { once: true });
      });
    }
  }

  async reconcileAndDrain(options: { waitForIdle?: boolean } = {}): Promise<void> {
    const records = await this.list(undefined, ({ state }) => state !== 'settled', { atOnce: true });
    const personas = new Set<string>();
    for (let record of records) {
      const placed = await this.inWorkspace(() => this.withoutLostPlace(record));
      if (placed.state === 'queued' && !placed.mailboxItemId) {
        try {
          record = (await this.route(record)).dispatch;
        } catch (error) {
          log.error(`Failed to re-admit Persona Flow dispatch ${record.id}:`, error);
          continue;
        }
      }
      record = await this.reconcileRecord(record);
      if (record.state === 'completed' && record.terminalProjectionsSettledAt === undefined) {
        try {
          const maintenance = await this.ensurePostActivityMaintenance(record);
          if (maintenance && maintenance !== 'later' && (maintenance.state === 'queued' || maintenance.state === 'running')) {
            personas.add(maintenance.personaId);
          }
        } catch (error) {
          log.warn(`Failed to reconcile maintenance for ${record.id}:`, error);
        }
      }
      if (record.state === 'queued' || record.state === 'running') personas.add(record.personaId);
    }
    // Reconcile queued or lease-expired Behavior diagnosis even when no source
    // dispatch remains. This is deliberately detached from source replay.
    void this.inWorkspace(async () => {
      await admitMissedBehaviorMaintenanceRuns(runtimeClock.now());
      await reconcileBehaviorMaintenanceRuns();
    }).catch((error) => {
      log.warn('Failed to reconcile Behavior maintenance lifecycle:', error);
    });
    if (options.waitForIdle === false) for (const personaId of personas) this.startSubmittedPump(personaId);
    else await Promise.all([...personas].map((personaId) => this.pump(personaId)));
  }

  async quiesce(personaId: string): Promise<void> {
    EnduringAgentIdSchema.parse(personaId);
    this.work.quiescedPersonas.add(personaId);
    this.takeBackPersonaBusyNotices(personaId, true);
    this.work.wakeTimers.get(personaId)?.timer.clear();
    this.work.wakeTimers.delete(personaId);
    const control = this.work.pumps.get(personaId);
    if (!control) return;
    control.cancelRequested = true;
    control.activeAbort?.abort();
    await control.promise;
  }
}

const workspaceDispatchers = new Map<string, PersonaFlowDispatcher>();
/** The start of the server and the API routes each load this file, while an agent does one thing at a time for all of them. */
const personaWorkRoot = globalThis as typeof globalThis & { __flujoPersonasAtWork?: Map<string, PersonasAtWork> };
const workByWorkspace = personaWorkRoot.__flujoPersonasAtWork ??= new Map<string, PersonasAtWork>();

function currentDispatcher(): PersonaFlowDispatcher {
  const workspaceId = getCurrentWorkspace();
  let dispatcher = workspaceDispatchers.get(workspaceId);
  if (!dispatcher) {
    const work = workByWorkspace.get(workspaceId) ?? nobodyAtWork();
    workByWorkspace.set(workspaceId, work);
    dispatcher = new PersonaFlowDispatcher({ workspaceId, work });
    workspaceDispatchers.set(workspaceId, dispatcher);
  }
  return dispatcher;
}

export function submitPersonaFlowDispatch(
  input: SubmitPersonaFlowDispatchInput,
  options?: SubmitPersonaFlowDispatchOptions,
): Promise<PersonaFlowDispatchSubmission> {
  return currentDispatcher().submit(input, options);
}

export function getPersonaFlowDispatch(
  dispatchId: string,
): Promise<PersonaFlowDispatchRecord | null> {
  return currentDispatcher().get(dispatchId);
}

export function listPersonaFlowDispatches(
  ...which: Parameters<PersonaFlowDispatcher['list']>
): Promise<PersonaFlowDispatchRecord[]> {
  return currentDispatcher().list(...which);
}

export function findPersonaFlowDispatchByAttribution(
  identity: PersonaFlowDispatchIdentity,
): Promise<PersonaFlowDispatchRecord> {
  return currentDispatcher().findByAttribution(identity);
}

export function resumePersonaFlowDispatch(
  input: ResumePersonaFlowDispatchInput,
  options?: ResumePersonaFlowDispatchOptions,
): Promise<PersonaFlowDispatchRecord> {
  return currentDispatcher().resume(input, options);
}

export function cancelPersonaFlowDispatch(
  input: CancelPersonaFlowDispatchInput,
  options?: CancelPersonaFlowDispatchOptions,
): Promise<PersonaFlowDispatchRecord> {
  return currentDispatcher().cancel(input, options);
}

export function cancelPersonaFlowDispatchById(
  input: CancelPersonaFlowDispatchByIdInput,
  options?: CancelPersonaFlowDispatchOptions,
): Promise<PersonaFlowDispatchRecord> {
  return currentDispatcher().cancelById(input, options);
}

export function putPersonaFlowDispatchAside(work: { personaId: string; dispatchId: string }): Promise<void> {
  return currentDispatcher().putAside(work);
}

export function reprioritizePersonaWorkItemDispatches(
  input: ReprioritizePersonaWorkItemDispatchInput,
): Promise<PersonaFlowDispatchRecord[]> {
  return currentDispatcher().reprioritizeWorkItem(input);
}

export function movePersonaWorkItemDispatch(
  input: MovePersonaWorkItemDispatchInput,
): Promise<MovePersonaWorkItemDispatchResult> {
  return currentDispatcher().moveWorkItem(input);
}

export function pumpPersonaFlowDispatches(personaId: string): Promise<void> {
  return currentDispatcher().pump(personaId);
}

export function waitForPersonaFlowDispatch(
  dispatchId: string,
  options?: WaitForPersonaFlowDispatchOptions,
): Promise<PersonaFlowDispatchRecord> {
  return currentDispatcher().wait(dispatchId, options);
}

export function reconcilePersonaFlowDispatches(
  options?: { waitForIdle?: boolean },
): Promise<void> {
  return currentDispatcher().reconcileAndDrain(options);
}

/** Startup hook: reconcile durable envelopes and kick pumps without blocking boot. */
export function startPersonaFlowDispatcher(): Promise<void> {
  return currentDispatcher().reconcileAndDrain({ waitForIdle: false });
}

export function quiescePersonaFlowDispatcher(personaId: string): Promise<void> {
  return currentDispatcher().quiesce(personaId);
}
