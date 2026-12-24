"use client";

import type {
  ActivateBehaviorRevisionInput,
  AddPersonaBehaviorInput,
  AssignPersonaWorkItemInput,
  AssignPersonaWorkItemResult,
  BehaviorBinding,
  BehaviorProposal,
  BehaviorProposalWithOutcome,
  BehaviorRevision,
  CopyPersonaFlowInput,
  CopyPersonaFlowResult,
  CreatePersonaCreationDraftInput,
  CreatePersonaInput,
  CreatePersonaWorkItemInput,
  ConflictResolutionAudit,
  MemoryConflictResolutionAction,
  MemoryItem,
  Persona,
  PersonaActivity,
  PersonaAppGrant,
  PersonaAppLaunchDescriptor,
  PersonaComposition,
  PersonaFlowReadiness,
  PersonaCreationReadiness,
  PersonaCreationReadinessInput,
  PersonaMailboxItem,
  PersonaNativeAbilityId,
  PersonaPresentationSummary,
  PersonaCreationDraft,
  PersonaVersionPage,
  PersonaWorkItem,
  RoleDefinition,
  RoleVersion,
  UpdatePersonaCompositionInput,
  UpdatePersonaCreationDraftInput,
  UpdatePersonaInput,
  UpdatePersonaWorkItemInput,
} from '@/shared/types/enduringAgent';
import type { TrashEntry } from '@/shared/types/trash';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';

const BASE = '/v1/personas';
const DRAFT_BASE = '/v1/persona-drafts';

export class PersonasApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PersonasApiError';
  }
}

export interface PersonaRuntimeProjection {
  personaId: string;
  lifecycleState: Persona['lifecycleState'];
  mailbox: {
    queued: number;
    ready: number;
    delayed: number;
    claimed: number;
    coalesced: number;
    completed: number;
    rejected: number;
  };
  activities: { running: number; waiting: number; terminal: number };
  active: null | { activityId: string; kind: PersonaActivity['kind']; expiresAt: number };
  waitingActivityIds: string[];
  leaseStatus: 'none' | 'active' | 'released' | 'expired';
  stuck: boolean;
  stuckIndicators: string[];
}

/** An app and what may be used of it; without a list of tools, all of them. */
export type PersonaAppChoice = Pick<PersonaAppGrant, 'mcpServerName' | 'enabledTools' | 'toolParameterPresets'>;
/** With what this window started from, so what another window changed meanwhile stays. */
export type PersonaAppChange = PersonaAppChoice & { before?: Omit<PersonaAppChoice, 'mcpServerName'> };

export interface PersonaDetail {
  persona: Persona;
  roleVersion: RoleVersion;
  behaviorBindings: BehaviorBinding[];
  behaviorRevisions: BehaviorRevision[];
  appGrants: PersonaAppGrant[];
  memoryItems: MemoryItem[];
  workItems: PersonaWorkItem[];
  activities: PersonaActivity[];
  mailboxItems: PersonaMailboxItem[];
  lease: {
    workspaceId: string;
    personaId: string;
    activityId: string;
    fencingToken: number;
    status: 'active' | 'released' | 'expired';
    acquiredAt: number;
    renewedAt: number;
    expiresAt: number;
    releasedAt?: number;
  } | null;
  runtime: {
    projection: PersonaRuntimeProjection;
    detectedStuckIndicators: string[];
    reconciliation: { attempted: boolean; changed: boolean; remainingStuck: boolean };
    recentEvents: Array<Record<string, unknown>>;
  };
  presentation: PersonaPresentationSummary;
}

export interface PersonaExecutionPreview {
  personaId: string;
  coreFlowRef?: string;
  apps: string[];
  behaviors: Array<{
    slotKey: string;
    name: string;
    description?: string;
  }>;
  nativeAbilities: PersonaNativeAbilityId[];
  readOnly: true;
}

export type PersonaWorkItemControlAction =
  | 'pause'
  | 'stop'
  | 'retry'
  | 'restart'
  | 'move_earlier'
  | 'move_later';

export interface PersonaWorkItemControlResult {
  action: PersonaWorkItemControlAction;
  workItem: PersonaWorkItem;
  admission?: AssignPersonaWorkItemResult['admission'];
  moved?: boolean;
}

export interface PromotePersonaImprovementInput {
  confirmation: 'PROMOTE';
  migrationNotes: string;
}

export interface PromotePersonaImprovementResult {
  proposal: BehaviorProposal;
  roleVersion: RoleVersion;
}

export type PersonaBundle = Omit<PersonaDetail, 'runtime' | 'presentation'>;

export interface MemoryConflictSummary {
  id: string;
  content: string;
  kind: MemoryItem['kind'];
  scope: MemoryItem['scope'];
  status: MemoryItem['status'];
  trust: MemoryItem['trust'];
  confidence: number;
  importance: number;
  updatedAt: number;
}

export interface MemorySearchResult {
  item: MemoryItem;
  score: number;
  core: boolean;
  conflicts?: MemoryConflictSummary[];
}

export interface PersonaMemoryQuery {
  query?: string;
  statuses?: MemoryItem['status'][];
  order?: 'review';
  limit?: number;
}

export interface ResolvePersonaMemoryConflictInput {
  counterpartId: string;
  action: MemoryConflictResolutionAction;
  reason: string;
  resolutionId?: string;
}

export interface ResolvePersonaMemoryConflictResult {
  resolutionId: string;
  audit: ConflictResolutionAudit;
  left: MemoryItem;
  right: MemoryItem;
}

export interface PersonaMemoryAvailabilityInput {
  validFrom?: number;
  validUntil?: number;
}

export interface RolesResponse {
  roleDefinitions: RoleDefinition[];
  roleVersions: RoleVersion[];
}

export interface StartPersonaConversationInput {
  id: string;
  title: string;
  flowId: null;
  personaTargetId: string;
  createdAt: number;
  updatedAt: number;
}

async function parse<T>(response: Response | Promise<Response>): Promise<T> {
  response = await response;
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null) as {
    error?: unknown;
    code?: unknown;
    details?: unknown;
  } | null;
  if (!response.ok) {
    const details = body?.details;
    throw new PersonasApiError(
      response.status,
      typeof body?.error === 'string' ? body.error : `Persona request failed (HTTP ${response.status}).`,
      typeof body?.code === 'string' ? body.code : undefined,
      details !== null && typeof details === 'object' && !Array.isArray(details)
        ? details as Record<string, unknown>
        : undefined,
    );
  }
  return body as T;
}

function personaPath(personaId: string, suffix = ''): string {
  return `${BASE}/${encodeURIComponent(personaId)}${suffix}`;
}

function draftPath(draftId: string): string {
  return `${DRAFT_BASE}/${encodeURIComponent(draftId)}`;
}

async function jsonRequest<T>(path: string, method: string, body?: unknown): Promise<T> {
  return parse<T>(await fetch(withWorkspaceUrl(path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

class PersonasService {
  list(): Promise<Persona[]> {
    return parse(fetch(withWorkspaceUrl(BASE)));
  }

  get(personaId: string): Promise<PersonaDetail> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId))));
  }

  executionPreview(personaId: string): Promise<PersonaExecutionPreview> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId, '/execution-preview'))));
  }

  create(input: CreatePersonaInput): Promise<PersonaBundle> {
    return jsonRequest(BASE, 'POST', input);
  }

  listDrafts(): Promise<PersonaCreationDraft[]> {
    return parse(fetch(withWorkspaceUrl(DRAFT_BASE)));
  }

  getDraft(draftId: string): Promise<PersonaCreationDraft> {
    return parse(fetch(withWorkspaceUrl(draftPath(draftId))));
  }

  createDraft(input: CreatePersonaCreationDraftInput): Promise<PersonaCreationDraft> {
    return jsonRequest(DRAFT_BASE, 'POST', input);
  }

  updateDraft(
    draftId: string,
    input: UpdatePersonaCreationDraftInput,
  ): Promise<PersonaCreationDraft> {
    return jsonRequest(draftPath(draftId), 'PATCH', input);
  }

  /** Undo with the trash entry it returns. */
  deleteDraft(draftId: string): Promise<TrashEntry | undefined> {
    return jsonRequest(draftPath(draftId), 'DELETE');
  }

  update(personaId: string, input: UpdatePersonaInput): Promise<Persona> {
    return jsonRequest(personaPath(personaId), 'PATCH', input);
  }

  /** What was there before each change of the agent, or of one of its tasks. */
  versions(personaId: string, { taskId, before }: { taskId?: string; before?: number } = {}): Promise<PersonaVersionPage> {
    const query = new URLSearchParams({
      ...(taskId ? { taskId } : {}),
      ...(before === undefined ? {} : { before: String(before) }),
    });
    return parse(fetch(withWorkspaceUrl(`${personaPath(personaId, '/versions')}?${query}`)));
  }

  /** Puts back what that change replaced; everything else stays as it is now. */
  restoreVersion(personaId: string, versionId: string, taskId?: string): Promise<unknown> {
    return jsonRequest(personaPath(personaId, '/versions'), 'POST', { versionId, taskId });
  }

  /** Undo with the trash entry it returns. */
  delete(personaId: string): Promise<TrashEntry> {
    return jsonRequest(personaPath(personaId), 'DELETE');
  }

  getComposition(personaId: string): Promise<PersonaComposition> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId, '/composition'))));
  }

  updateComposition(
    personaId: string,
    input: UpdatePersonaCompositionInput,
  ): Promise<PersonaComposition> {
    return jsonRequest(personaPath(personaId, '/composition'), 'PATCH', input);
  }

  addBehavior(personaId: string, input: AddPersonaBehaviorInput): Promise<PersonaComposition> {
    return jsonRequest(personaPath(personaId, '/composition/behaviors'), 'POST', input);
  }

  copyCompositionFlow(
    personaId: string,
    input: CopyPersonaFlowInput,
  ): Promise<CopyPersonaFlowResult> {
    return jsonRequest(personaPath(personaId, '/composition/copy'), 'POST', input);
  }

  roles(signal?: AbortSignal): Promise<RolesResponse> {
    return parse(fetch(withWorkspaceUrl('/v1/roles'), { signal }));
  }

  flowReadiness(
    flowRef: string,
    options: { allowModelFallback?: boolean } = {},
  ): Promise<PersonaFlowReadiness> {
    const params = new URLSearchParams();
    if (options.allowModelFallback) params.set('allowModelFallback', '1');
    const query = params.size > 0 ? `?${params.toString()}` : '';
    return parse(fetch(withWorkspaceUrl(
      `/v1/flows/${encodeURIComponent(flowRef)}/readiness${query}`,
    )));
  }

  startConversation(input: StartPersonaConversationInput): Promise<{ id: string }> {
    return jsonRequest('/v1/chat/conversations', 'POST', input);
  }

  memories(
    personaId: string,
    query?: string | PersonaMemoryQuery,
  ): Promise<MemorySearchResult[]> {
    const options: PersonaMemoryQuery = typeof query === 'string' ? { query } : query ?? {};
    const statuses = options.statuses ?? ['candidate', 'active', 'superseded', 'forgotten'];
    const params = new URLSearchParams({
      status: statuses.join(','),
      limit: String(options.limit ?? (options.order === 'review' ? 20 : 200)),
    });
    if (options.query?.trim()) params.set('q', options.query.trim());
    if (options.order) params.set('order', options.order);
    return parse(fetch(withWorkspaceUrl(`${personaPath(personaId, '/memories')}?${params}`)));
  }

  createMemory(
    personaId: string,
    input: { content: string; requestId: string } & PersonaMemoryAvailabilityInput,
  ): Promise<MemoryItem> {
    const observedAt = Date.now();
    return jsonRequest(personaPath(personaId, '/memories'), 'POST', {
      id: input.requestId,
      personaId,
      kind: 'semantic',
      scope: 'persona',
      content: input.content,
      confidence: 1,
      importance: 0.5,
      status: 'active',
      trust: 'explicit_user',
      ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
      ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
      sourceRefs: [{
        kind: 'user_statement',
        id: `persona-desk-create-${input.requestId}`,
        observedAt,
      }],
    });
  }

  activateMemory(personaId: string, memoryId: string): Promise<MemoryItem> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}/activate`,
    ), 'POST');
  }

  correctMemory(
    personaId: string,
    memory: MemoryItem,
    content: string,
    availability: PersonaMemoryAvailabilityInput = {
      validFrom: memory.validFrom,
      validUntil: memory.validUntil,
    },
  ): Promise<MemoryItem> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memory.id)}/correct`,
    ), 'POST', {
      content,
      confidence: memory.confidence,
      importance: memory.importance,
      ...(availability.validFrom !== undefined ? { validFrom: availability.validFrom } : {}),
      ...(availability.validUntil !== undefined ? { validUntil: availability.validUntil } : {}),
      sourceRefs: [{
        kind: 'user_statement',
        id: `persona-desk-correction-${memory.id}`,
        observedAt: Date.now(),
      }],
      expectedUpdatedAt: memory.updatedAt,
    });
  }

  forgetMemory(personaId: string, memoryId: string): Promise<MemoryItem> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}`,
    ), 'DELETE');
  }

  /**
   * Answers with the note that says the text from now on: an earlier text takes the place of the one that replaced it.
   * With `toReview` a forgotten note waits for a look again, instead of being remembered from now on.
   */
  restoreMemory(personaId: string, memoryId: string, toReview = false): Promise<MemoryItem> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}/restore`,
    ), 'POST', { toReview });
  }

  /** Counts for every agent with memory in this workspace. */
  confirmsByItself(): Promise<boolean> {
    return parse<{ autoPromoteEnabled: boolean }>(fetch(withWorkspaceUrl(`${BASE}/memory-settings`)))
      .then(({ autoPromoteEnabled }) => autoPromoteEnabled);
  }

  setConfirmsByItself(autoPromoteEnabled: boolean): Promise<unknown> {
    return jsonRequest(`${BASE}/memory-settings`, 'PATCH', { autoPromoteEnabled });
  }

  resolveMemoryConflict(
    personaId: string,
    memoryId: string,
    input: ResolvePersonaMemoryConflictInput,
  ): Promise<ResolvePersonaMemoryConflictResult> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}/resolve-conflict`,
    ), 'POST', input);
  }

  /** Undo for a decision between two notes: the question is open again. */
  reopenMemoryConflict(personaId: string, memoryId: string, resolutionId: string): Promise<MemoryItem> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}/resolve-conflict`,
    ), 'DELETE', { resolutionId });
  }

  pinMemory(personaId: string, memoryId: string, pin: boolean): Promise<MemoryItem[]> {
    return jsonRequest(personaPath(
      personaId,
      `/memories/${encodeURIComponent(memoryId)}/pin`,
    ), pin ? 'POST' : 'DELETE');
  }

  createWorkItem(personaId: string, input: Omit<CreatePersonaWorkItemInput, 'personaId'>): Promise<PersonaWorkItem> {
    return jsonRequest(personaPath(personaId, '/work-items'), 'POST', input);
  }

  listWorkItems(personaId: string): Promise<PersonaWorkItem[]> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId, '/work-items'))));
  }

  creationReadiness(input: PersonaCreationReadinessInput, signal?: AbortSignal): Promise<PersonaCreationReadiness> {
    return parse(fetch(withWorkspaceUrl(`${BASE}/readiness`), {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }));
  }

  getWorkItem(personaId: string, workItemId: string): Promise<PersonaWorkItem> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId, `/work-items/${encodeURIComponent(workItemId)}`))));
  }

  assignWorkItem(
    personaId: string,
    workItemId: string,
    input: AssignPersonaWorkItemInput,
  ): Promise<AssignPersonaWorkItemResult> {
    return jsonRequest(personaPath(
      personaId,
      `/work-items/${encodeURIComponent(workItemId)}/assign`,
    ), 'POST', input);
  }

  controlWorkItem(
    personaId: string,
    workItemId: string,
    action: PersonaWorkItemControlAction,
  ): Promise<PersonaWorkItemControlResult> {
    return jsonRequest(personaPath(
      personaId,
      `/work-items/${encodeURIComponent(workItemId)}/control`,
    ), 'POST', { action });
  }

  updateWorkItem(
    personaId: string,
    workItemId: string,
    input: UpdatePersonaWorkItemInput,
  ): Promise<PersonaWorkItem> {
    return jsonRequest(personaPath(
      personaId,
      `/work-items/${encodeURIComponent(workItemId)}`,
    ), 'PATCH', input);
  }

  deleteWorkItem(personaId: string, workItemId: string): Promise<TrashEntry> {
    return jsonRequest(personaPath(
      personaId,
      `/work-items/${encodeURIComponent(workItemId)}`,
    ), 'DELETE');
  }

  activateBehavior(
    personaId: string,
    behaviorId: string,
    input: ActivateBehaviorRevisionInput,
  ): Promise<{ binding: BehaviorBinding; revision: BehaviorRevision }> {
    return jsonRequest(personaPath(
      personaId,
      `/behaviors/${encodeURIComponent(behaviorId)}/activate`,
    ), 'POST', input);
  }

  improvements(personaId: string): Promise<BehaviorProposalWithOutcome[]> {
    return parse(fetch(withWorkspaceUrl(personaPath(personaId, '/improvements'))));
  }

  applyImprovement(personaId: string, proposalId: string): Promise<BehaviorProposal> {
    return jsonRequest(personaPath(
      personaId,
      `/improvements/${encodeURIComponent(proposalId)}/apply`,
    ), 'POST');
  }

  rejectImprovement(personaId: string, proposalId: string): Promise<BehaviorProposal> {
    return jsonRequest(personaPath(
      personaId,
      `/improvements/${encodeURIComponent(proposalId)}/reject`,
    ), 'POST');
  }

  /** Undo for `rejectImprovement`. */
  reopenImprovement(personaId: string, proposalId: string): Promise<BehaviorProposal> {
    return jsonRequest(personaPath(
      personaId,
      `/improvements/${encodeURIComponent(proposalId)}/reject`,
    ), 'DELETE');
  }

  undoImprovement(personaId: string, proposalId: string): Promise<BehaviorProposal> {
    return jsonRequest(personaPath(
      personaId,
      `/improvements/${encodeURIComponent(proposalId)}/undo`,
    ), 'POST');
  }

  promoteImprovement(
    personaId: string,
    proposalId: string,
    input: PromotePersonaImprovementInput,
  ): Promise<PromotePersonaImprovementResult> {
    return jsonRequest(personaPath(
      personaId,
      `/improvements/${encodeURIComponent(proposalId)}/promote`,
    ), 'POST', input);
  }

  grantApp(personaId: string, app: PersonaAppChoice): Promise<PersonaAppGrant> {
    return jsonRequest(personaPath(personaId, '/app-grants'), 'POST', app);
  }

  revokeApp(personaId: string, grantId: string): Promise<void> {
    return jsonRequest(personaPath(
      personaId,
      `/app-grants/${encodeURIComponent(grantId)}`,
    ), 'DELETE');
  }

  /** Other tools of the same app, or another app in its place. */
  changeApp(
    personaId: string,
    grantId: string,
    app: PersonaAppChange,
  ): Promise<PersonaAppGrant> {
    return jsonRequest(personaPath(
      personaId,
      `/app-grants/${encodeURIComponent(grantId)}`,
    ), 'PATCH', app);
  }

  authorizeAppLaunch(
    personaId: string,
    grantId: string,
    uri: string,
  ): Promise<PersonaAppLaunchDescriptor> {
    return jsonRequest(personaPath(
      personaId,
      `/app-grants/${encodeURIComponent(grantId)}/launch`,
    ), 'POST', { uri });
  }

  recoverRuntime(personaId: string): Promise<unknown> {
    return jsonRequest(personaPath(personaId, '/runtime-recovery'), 'POST', {
      confirmation: 'RECOVER',
    });
  }
}

export const personasService = new PersonasService();
