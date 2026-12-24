import { z } from 'zod';

import { supportsEmbeddings } from '@/shared/types/model/embeddings';
import { mergeChanges } from '@/shared/utils/mergeChanges';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace } from '@/utils/workspace';
import {
  CreateMemoryItemInputSchema,
  ENDURING_AGENT_SCHEMA_VERSION,
  ResolveMemoryConflictInputSchema,
  EnduringAgentIdSchema,
  MEMORY_KINDS,
  MEMORY_SCOPES,
  MEMORY_STATUSES,
  MEMORY_TRUST_LEVELS,
  MemoryItemSchema,
  MemorySourceRefSchema,
  type ConflictResolutionAudit,
  type CreateMemoryItemInput,
  type MemoryItem,
  type MemoryKind,
  type MemoryScope,
  type MemoryStatus,
  type MemoryTrust,
  type Persona,
} from '@/shared/types/enduringAgent';

import type { PersonaActivityMutationContext } from '@/backend/execution/flow/types';

import {
  PersonaDomainConflictError,
  PersonaDomainNotFoundError,
  type PersonaDomainMutationOptions,
  withPersonaDomainMutation,
} from './domainMutation';
import { randomEnduringAgentId } from './ids';
import {
  buildReinforcedMemoryItem,
  findConfirmedSameNote,
  memoryStatementKey,
} from './memoryDeduplication';
import {
  buildSemanticMemoryScores,
  listPersonaEmbeddings,
  type SemanticMemoryScore,
} from './memoryEmbeddingStore';
import {
  recordSemanticRecallCandidates,
  recordSemanticRecallFallback,
  recordSemanticRecallStage,
} from './memoryRecallMetrics';
import { getMemoryQueryVectorCache } from './memoryQueryVectorCache';
import { getMemorySettings } from './memorySettings';
import {
  MEMORY_DEDUP_SETTINGS,
  MEMORY_RANKING_WEIGHTS,
  MEMORY_SEMANTIC_FLOOR,
  lowercaseMemoryContent,
  scoreMemoryCandidate,
  semanticCandidateEligible,
} from './memoryRanking';
import { lexicalRelationScorer } from './memorySimilarity';
import {
  compareMemoryReviewCandidates,
  memoryReviewScore,
} from './memoryReviewRanking';
import { normalizeMemorySourceRefs } from './provenance';
import {
  getMemoryItem,
  getPersona,
  getRoleVersion,
  listMemoryItems,
  saveMemoryItem,
  saveMemoryItems,
} from './store';

const log = createLogger('backend/services/enduringAgents/memoryKernel');

const MemorySearchQuerySchema = z.object({
  query: z.string().trim().max(2_000).optional(),
  kinds: z.array(z.enum(MEMORY_KINDS)).optional(),
  scopes: z.array(z.enum(MEMORY_SCOPES)).optional(),
  statuses: z.array(z.enum(MEMORY_STATUSES)).optional(),
  trust: z.array(z.enum(MEMORY_TRUST_LEVELS)).optional(),
  coreOnly: z.boolean().optional(),
  mode: z.enum(['lexical', 'hybrid']).optional(),
  order: z.enum(['review']).optional(),
  asOf: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();

const CorrectMemoryInputSchema = z.object({
  content: z.string().trim().min(1).max(100_000),
  confidence: z.number().min(0).max(1).optional(),
  importance: z.number().min(0).max(1).optional(),
  sourceRefs: z.array(MemorySourceRefSchema).min(1).max(100),
  validFrom: z.number().int().nonnegative().optional(),
  validUntil: z.number().int().nonnegative().optional(),
  expectedUpdatedAt: z.number().int().nonnegative().optional(),
}).strict();

export interface MemoryMutationOptions extends PersonaDomainMutationOptions {
  /** Explicit local review gate for activating model-inferred candidates. */
  reviewed?: boolean;
  /** Keep the note apart from one that says the same (used by correctMemory which has explicit supersede semantics). */
  skipNearDuplicateMerge?: boolean;
}

export type MemoryRecallMode = 'lexical' | 'hybrid';

export interface MemorySearchQuery {
  query?: string;
  kinds?: MemoryKind[];
  scopes?: MemoryScope[];
  statuses?: MemoryStatus[];
  trust?: MemoryTrust[];
  coreOnly?: boolean;
  /** Internal comparison control. Omitted preserves workspace-configured behavior. */
  mode?: MemoryRecallMode;
  /** Specialized unreviewed-candidate ordering. Omitted preserves recall ordering. */
  order?: 'review';
  asOf?: number;
  limit?: number;
}

export interface MemoryConflictSummary {
  id: string;
  content: string;
  kind: MemoryKind;
  scope: MemoryScope;
  status: MemoryStatus;
  trust: MemoryTrust;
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

export type ResolveMemoryConflictInput = z.infer<typeof ResolveMemoryConflictInputSchema>;

export interface ResolveMemoryConflictResult {
  resolutionId: string;
  audit: ConflictResolutionAudit;
  left: MemoryItem;
  right: MemoryItem;
}

export interface CorrectMemoryInput {
  content: string;
  confidence?: number;
  importance?: number;
  sourceRefs: CreateMemoryItemInput['sourceRefs'];
  validFrom?: number;
  validUntil?: number;
  expectedUpdatedAt?: number;
}

function assertPersonaMayChangeMemory(
  persona: Persona,
  options: PersonaDomainMutationOptions,
): void {
  if (options.executionAuthority && persona.autonomyLevel === 'locked') {
    throw new PersonaDomainConflictError(
      'Automatic memory changes are turned off for this Persona.',
      'PERSONA_LEARNING_DISABLED',
      { reason: 'learning_disabled' },
    );
  }
}

function stableSourceRefValue(memory: MemoryItem): string {
  return JSON.stringify(memory.sourceRefs.map(({ observedAt: _observedAt, ...sourceRef }) => sourceRef));
}

/** The stored note a new one is added to, because both say the same. */
async function findSameNote(record: MemoryItem): Promise<MemoryItem | undefined> {
  const notes = await listMemoryItems(record.personaId);
  const confirmed = findConfirmedSameNote(notes, record);
  if (confirmed || record.status !== 'candidate') return confirmed;
  // Seen again before anybody confirmed it: the same waiting note, with one more source.
  const statement = memoryStatementKey(record);
  return notes.find(note => (
    note.status === 'candidate'
    && note.trust === record.trust
    && !note.supersedes?.length
    && memoryStatementKey(note) === statement
  ));
}

function requireOwnedMemory(item: MemoryItem | null, personaId: string, requestedId: string): MemoryItem {
  if (!item || item.personaId !== personaId) {
    throw new PersonaDomainNotFoundError('MemoryItem', requestedId);
  }
  return item;
}

export function assertActivationPolicy(
  trust: MemoryTrust,
  status: MemoryStatus,
  options: MemoryMutationOptions,
  sourceKinds: readonly string[],
): void {
  if (status !== 'active') return;
  if (trust === 'external_untrusted') {
    throw new PersonaDomainConflictError('Untrusted external content cannot be activated.');
  }
  if (trust === 'model_inference' && !options.reviewed) {
    throw new PersonaDomainConflictError('Model-inferred memory requires explicit review before activation.');
  }
  if (trust === 'explicit_user' && !sourceKinds.includes('user_statement')) {
    throw new PersonaDomainConflictError('Explicit-user memory requires user-statement provenance.');
  }
  if (trust === 'verified_tool' && !sourceKinds.includes('tool_result')) {
    throw new PersonaDomainConflictError('Verified-tool memory requires tool-result provenance.');
  }
}

function reviewDeadline(now: number, { candidateExpiryDays }: { candidateExpiryDays: number }): number | undefined {
  return candidateExpiryDays > 0 ? now + candidateExpiryDays * 24 * 60 * 60 * 1000 : undefined;
}

function sameConflictPair(audit: ConflictResolutionAudit, leftId: string, rightId: string): boolean {
  return audit.memoryIds.includes(leftId) && audit.memoryIds.includes(rightId);
}

async function addConflictLinks(note: MemoryItem, ids: readonly string[]): Promise<MemoryItem> {
  if (ids.every(id => note.conflictsWith?.includes(id))) return note;
  return saveMemoryItem({
    ...note,
    conflictsWith: [...new Set([...(note.conflictsWith ?? []), ...ids])].sort(),
    updatedAt: Math.max(Date.now(), note.updatedAt + 1),
  });
}

/**
 * Stores on both sides that a note contradicts others, except where the user already
 * settled it. The store has no durable multi-record transaction: the targets are written
 * first, every step is idempotent, and the lifecycle sweep repairs a crash in between.
 */
async function linkContradictions(
  note: MemoryItem,
  contradicting: readonly MemoryItem[],
): Promise<MemoryItem> {
  const targets = contradicting.filter(target => (
    target.id !== note.id
    && ![...(note.conflictResolutions ?? []), ...(target.conflictResolutions ?? [])]
      .some(audit => sameConflictPair(audit, note.id, target.id))
  ));
  for (const target of targets) await addConflictLinks(target, [note.id]);
  return addConflictLinks(note, targets.map(target => target.id));
}

async function createMemoryWithinMutation(
  input: CreateMemoryItemInput,
  options: MemoryMutationOptions,
  activityId?: string,
): Promise<MemoryItem> {
  const now = Date.now();
  const settings = await getMemorySettings();
  const invokedByFlow = Boolean(options.executionAuthority);
  const trust: MemoryTrust = invokedByFlow ? 'model_inference' : input.trust;
  const status: 'candidate' | 'active' = invokedByFlow ? 'candidate' : input.status ?? 'candidate';
  const refs = [...input.sourceRefs];

  const expiresAt = status === 'candidate' ? reviewDeadline(now, settings) : undefined;
  if (activityId && !refs.some((ref) => ref.kind === 'activity' && ref.id === activityId)) {
    refs.push({ kind: 'activity', id: activityId, observedAt: now });
  }
  assertActivationPolicy(trust, status, options, refs.map((ref) => ref.kind));
  const record = MemoryItemSchema.parse({
    schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
    id: input.id ?? randomEnduringAgentId('memory'),
    personaId: input.personaId,
    kind: input.kind,
    scope: input.scope,
    status,
    content: input.content,
    confidence: input.confidence,
    importance: input.importance,
    sourceRefs: normalizeMemorySourceRefs(refs, {
      now,
      producer: invokedByFlow ? 'persona-flow-proposal' : undefined,
      digestMaterial: input.content,
    }),
    trust,
    ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
    ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
    ...(input.supersedes?.length ? { supersedes: input.supersedes } : {}),
    ...(input.conflictsWith?.length ? { conflictsWith: [...new Set(input.conflictsWith)].sort() } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    createdAt: now,
    updatedAt: now,
  }) as MemoryItem;

  const explicitIds = [...new Set(record.conflictsWith ?? [])].filter(id => id !== record.id).sort();
  const explicitTargets = explicitIds.length > 0
    ? await listMemoryItems(record.personaId, { ids: explicitIds })
    : [];
  if (
    explicitTargets.length !== explicitIds.length
    || explicitTargets.some(target => target.personaId !== record.personaId)
  ) {
    throw new PersonaDomainConflictError('conflictsWith must reference existing memories owned by this Persona.');
  }

  const automaticTargets = settings.conflictDetectionEnabled
    ? await listMemoryItems(record.personaId, {
      statuses: ['active'],
      kinds: [record.kind],
      scopes: [record.scope],
      limit: 200,
      order: 'updated_at',
    })
    : [];
  const supersededIds = new Set(record.supersedes ?? []);
  const detectedTargets = automaticTargets.filter(target => (
    target.id !== record.id
    && !supersededIds.has(target.id)
    && lexicalRelationScorer.score(
      target.content,
      record.content,
      settings.conflictSimilarityThreshold,
    ).relation === 'contradict'
  ));
  const contradicting = [...new Map(
    [...explicitTargets, ...detectedTargets].map(target => [target.id, target]),
  ).values()];

  const existing = await getMemoryItem(record.personaId, record.id);
  if (
    existing
    && existing.personaId === record.personaId
    && existing.kind === record.kind
    && existing.scope === record.scope
    && existing.status === record.status
    && existing.content === record.content
    && existing.confidence === record.confidence
    && existing.importance === record.importance
    && existing.trust === record.trust
    && stableSourceRefValue(existing) === stableSourceRefValue(record)
    && JSON.stringify(existing.supersedes ?? []) === JSON.stringify(record.supersedes ?? [])
  ) {
    return linkContradictions(existing, contradicting);
  }

  if (
    (!existing || memoryStatementKey(existing) === memoryStatementKey(record))
    && explicitIds.length === 0
    && MEMORY_DEDUP_SETTINGS.enabled
    && !options.skipNearDuplicateMerge
    && !record.supersedes?.length
  ) {
    const survivor = await findSameNote(record);
    if (survivor) {
      const reinforced = await saveMemoryItem({
        ...buildReinforcedMemoryItem(survivor, {
          now,
          incomingTrust: record.trust,
          incomingSourceRefs: record.sourceRefs,
          canUpgradeTrust: (nextTrust) => {
            try {
              assertActivationPolicy(
                nextTrust,
                survivor.status,
                options,
                record.sourceRefs.map((ref) => ref.kind),
              );
              return true;
            } catch {
              return false;
            }
          },
        }),
        ...(survivor.status === 'candidate' ? { expiresAt: record.expiresAt } : {}),
      });
      log.debug('Added a repeated note to the one that says the same', {
        survivorId: survivor.id,
        kind: record.kind,
        scope: record.scope,
      });
      return linkContradictions(reinforced, contradicting);
    }
  }

  if (existing) {
    throw new PersonaDomainConflictError(`MemoryItem ${JSON.stringify(record.id)} already exists.`);
  }
  const { conflictsWith: _linkedBelow, ...unlinked } = record;
  return linkContradictions(await saveMemoryItem(unlinked), contradicting);
}

/**
 * Trusted storage boundary for a validated memory candidate.
 *
 * Model-facing callers should use the `remember` Persona tool instead of
 * invoking this operation directly. Keeping the mutation name distinct from
 * the proposal tool makes the trust boundary explicit while the compatibility
 * wrapper below preserves the existing service API.
 */
export async function storeMemoryCandidate(
  input: CreateMemoryItemInput,
  options: MemoryMutationOptions = {},
): Promise<MemoryItem> {
  const parsed = CreateMemoryItemInputSchema.parse(input) as CreateMemoryItemInput;
  return withPersonaDomainMutation(parsed.personaId, options, ({ persona, activity }) => {
    assertPersonaMayChangeMemory(persona, options);
    return createMemoryWithinMutation(parsed, options, activity?.id);
  });
}

/** @deprecated Prefer `storeMemoryCandidate` for new internal persistence code. */
export async function rememberMemory(
  input: CreateMemoryItemInput,
  options: MemoryMutationOptions = {},
): Promise<MemoryItem> {
  return storeMemoryCandidate(input, options);
}

export async function getPersonaMemory(personaId: string, memoryId: string): Promise<MemoryItem> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(memoryId);
  return requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
}

function withIds(note: MemoryItem, field: 'supersedes' | 'conflictsWith', ids: readonly string[]): MemoryItem {
  const { [field]: _before, ...rest } = note;
  return ids.length > 0 ? { ...rest, [field]: [...new Set(ids)].sort() } : rest;
}

/** The note that says today what the given one said, which is the note itself when nothing took its place. */
function currentVersion(memoryId: string, notes: readonly MemoryItem[]): MemoryItem | undefined {
  const seen = new Set<string>();
  let current = notes.find(({ id }) => id === memoryId);
  while (current && !seen.has(current.id)) {
    const { id } = current;
    seen.add(id);
    current = notes.find(({ supersedes }) => supersedes?.includes(id)) ?? current;
  }
  return current;
}

/** Both notes count again as before the decision, and they contradict each other again. */
async function takeBackDecision(
  { persona, updatePersona }: Pick<PersonaActivityMutationContext, 'persona' | 'updatePersona'>,
  { resolutionId, memoryIds, winnerId, before }: ConflictResolutionAudit,
): Promise<void> {
  const now = Date.now();
  const settings = await getMemorySettings();
  const notes = await listMemoryItems(persona.id);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const changed = new Set<string>();
  const edit = (id: string, change: (note: MemoryItem) => MemoryItem) => {
    const note = byId.get(id);
    if (!note) return;
    byId.set(id, { ...change(note), updatedAt: Math.max(now, note.updatedAt + 1) });
    changed.add(id);
  };
  const droppedId = winnerId === undefined ? undefined : memoryIds.find((id) => id !== winnerId);
  const today = memoryIds.map((id) => (id === droppedId ? id : currentVersion(id, notes)?.id ?? id));

  for (const id of memoryIds) {
    edit(id, ({ conflictResolutions = [], ...note }) => {
      const others = conflictResolutions.filter((audit) => audit.resolutionId !== resolutionId);
      return { ...note, ...(others.length > 0 ? { conflictResolutions: others } : {}) };
    });
  }
  if (winnerId && droppedId) {
    edit(winnerId, (note) => withIds(note, 'supersedes', (note.supersedes ?? []).filter((id) => id !== droppedId)));
    edit(droppedId, (note) => (note.status === 'superseded' ? {
      ...note,
      status: before?.status ?? 'active',
      ...(before?.status === 'candidate' ? { expiresAt: reviewDeadline(now, settings) } : {}),
    } : note));
  }
  today.forEach((id, index) => {
    edit(id, (note) => withIds(note, 'conflictsWith', [...note.conflictsWith ?? [], today[1 - index]]));
  });
  await saveMemoryItems(persona.id, [...changed].flatMap((id) => byId.get(id) ?? []));

  if (!before) return;
  const core = persona.coreMemoryItemIds ?? [];
  const rest = core.filter((id) => !today.includes(id));
  const found = core.findIndex((id) => today.includes(id));
  const place = found < 0 ? rest.length : found;
  const next = [...rest.slice(0, place), ...before.core.map((id) => today[memoryIds.indexOf(id)] ?? id), ...rest.slice(place)];
  if (JSON.stringify(next) !== JSON.stringify(core)) {
    await updatePersona({ ...persona, coreMemoryItemIds: next, updatedAt: Math.max(now, persona.updatedAt + 1) });
  }
}

/** Undo for a decision between two notes, also for "both are right". */
export async function reopenMemoryConflict(
  personaId: string,
  memoryId: string,
  resolutionId: string,
  options: PersonaDomainMutationOptions = {},
): Promise<MemoryItem> {
  if (options.executionAuthority) {
    throw new PersonaDomainConflictError('A model-run tool cannot take back a decision about memory.');
  }
  return withPersonaDomainMutation(personaId, options, async (context) => {
    const item = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    const decision = item.conflictResolutions?.find((audit) => audit.resolutionId === resolutionId);
    if (!decision) return item;
    await takeBackDecision(context, decision);
    return requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
  });
}

export async function resolveMemoryConflict(
  personaId: string,
  memoryId: string,
  input: ResolveMemoryConflictInput,
  options: MemoryMutationOptions = {},
): Promise<ResolveMemoryConflictResult> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(memoryId);
  const parsed = ResolveMemoryConflictInputSchema.parse(input);
  if (options.executionAuthority) {
    throw new PersonaDomainConflictError(
      'A model-run tool may only propose a conflict resolution for human review.',
    );
  }
  if (memoryId === parsed.counterpartId) {
    throw new PersonaDomainConflictError('A memory cannot resolve a conflict with itself.');
  }

  return withPersonaDomainMutation(personaId, options, async ({ persona, updatePersona }) => {
    const left = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    const right = requireOwnedMemory(
      await getMemoryItem(personaId, parsed.counterpartId),
      personaId,
      parsed.counterpartId,
    );
    const resolutionId = parsed.resolutionId ?? randomEnduringAgentId('memresolution');
    const leftReplay = left.conflictResolutions?.find(audit => audit.resolutionId === resolutionId);
    const rightReplay = right.conflictResolutions?.find(audit => audit.resolutionId === resolutionId);
    const replayAudits = [leftReplay, rightReplay].filter(
      (audit): audit is ConflictResolutionAudit => audit !== undefined,
    );
    if (
      replayAudits.some(replay => (
        replay.action !== parsed.action
        || replay.reason !== parsed.reason
        || replay.memoryIds[0] !== left.id
        || replay.memoryIds[1] !== right.id
      ))
      || (leftReplay && rightReplay && JSON.stringify(leftReplay) !== JSON.stringify(rightReplay))
    ) {
      throw new PersonaDomainConflictError('Resolution ID was already used for a different decision.');
    }
    const replay = replayAudits[0];
    const histories = [...(left.conflictResolutions ?? []), ...(right.conflictResolutions ?? [])];
    const competing = histories.find(audit => (
      audit.resolutionId !== resolutionId
      && sameConflictPair(audit, left.id, right.id)
    ));
    if (competing) {
      throw new PersonaDomainConflictError('This memory conflict was already resolved.');
    }
    const linked = left.conflictsWith?.includes(right.id) || right.conflictsWith?.includes(left.id);
    if (!linked && !replay) {
      throw new PersonaDomainConflictError('The memories do not have an unresolved conflict relation.');
    }

    const updateCoreForWinner = async (resolvedLeft: MemoryItem, resolvedRight: MemoryItem) => {
      if (parsed.action === 'keep_both') return;
      const loserId = parsed.action === 'keep_left' ? right.id : left.id;
      const winner = parsed.action === 'keep_left' ? resolvedLeft : resolvedRight;
      const currentCore = persona.coreMemoryItemIds ?? [];
      const nextCore = [...new Set(currentCore.flatMap(id => (
        id !== loserId ? [id] : winner.status === 'active' ? [winner.id] : []
      )))];
      if (JSON.stringify(nextCore) !== JSON.stringify(currentCore)) {
        await updatePersona({
          ...persona,
          coreMemoryItemIds: nextCore,
          updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
        });
      }
    };
    if (leftReplay && rightReplay && !linked) {
      await updateCoreForWinner(left, right);
      return { resolutionId, audit: leftReplay, left, right };
    }

    const winnerId = parsed.action === 'keep_left'
      ? left.id
      : parsed.action === 'keep_right' ? right.id : undefined;
    const dropped = parsed.action === 'keep_left' ? right : parsed.action === 'keep_right' ? left : undefined;
    const audit: ConflictResolutionAudit = replay ?? {
      resolutionId,
      memoryIds: [left.id, right.id],
      action: parsed.action,
      ...(winnerId ? { winnerId } : {}),
      actor: 'user',
      authority: 'manual_api',
      reason: parsed.reason,
      resolvedAt: Date.now(),
      ...(dropped ? {
        before: {
          status: dropped.status === 'candidate' ? 'candidate' : 'active',
          core: (persona.coreMemoryItemIds ?? []).filter((id) => id === left.id || id === right.id),
        },
      } : {}),
    };
    const appendAudit = (item: MemoryItem): ConflictResolutionAudit[] => {
      const history = item.conflictResolutions ?? [];
      return history.some(entry => entry.resolutionId === resolutionId)
        ? history
        : [...history, audit];
    };
    const withoutCounterpart = (item: MemoryItem, counterpartId: string): string[] | undefined => {
      const links = (item.conflictsWith ?? []).filter(id => id !== counterpartId);
      return links.length > 0 ? links : undefined;
    };
    const nextTimestamp = (item: MemoryItem) => Math.max(Date.now(), item.updatedAt + 1);

    let nextLeft: MemoryItem = {
      ...left,
      conflictsWith: withoutCounterpart(left, right.id),
      conflictResolutions: appendAudit(left),
      updatedAt: nextTimestamp(left),
    };
    let nextRight: MemoryItem = {
      ...right,
      conflictsWith: withoutCounterpart(right, left.id),
      conflictResolutions: appendAudit(right),
      updatedAt: nextTimestamp(right),
    };
    if (parsed.action === 'keep_left') {
      nextLeft = {
        ...nextLeft,
        supersedes: [...new Set([...(nextLeft.supersedes ?? []), right.id])].sort(),
      };
      nextRight = { ...nextRight, status: 'superseded' };
    } else if (parsed.action === 'keep_right') {
      nextRight = {
        ...nextRight,
        supersedes: [...new Set([...(nextRight.supersedes ?? []), left.id])].sort(),
      };
      nextLeft = { ...nextLeft, status: 'superseded' };
    }

    // Undefined optional fields must be omitted for strict persistence and clean API output.
    if (!nextLeft.conflictsWith) delete nextLeft.conflictsWith;
    if (!nextRight.conflictsWith) delete nextRight.conflictsWith;
    const savedLeft = await saveMemoryItem(nextLeft);
    const savedRight = await saveMemoryItem(nextRight);

    await updateCoreForWinner(savedLeft, savedRight);
    return { resolutionId, audit, left: savedLeft, right: savedRight };
  });
}

function queryTerms(query: string | undefined): string[] {
  return [...new Set((query?.toLocaleLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []))];
}

export interface SemanticRecallContext {
  readonly scores: ReadonlyMap<string, SemanticMemoryScore>;
  readonly floor: number;
  readonly lexicalWeight: number;
  readonly semanticWeight: number;
}

function lexicalRecallContext(
  floor: number = MEMORY_SEMANTIC_FLOOR,
): SemanticRecallContext {
  return {
    scores: new Map(),
    floor,
    lexicalWeight: 1,
    semanticWeight: 0,
  };
}

function semanticFallback(
  reason: string,
  floor: number = MEMORY_SEMANTIC_FLOOR,
): SemanticRecallContext {
  recordSemanticRecallFallback(reason);
  log.debug('Semantic recall unavailable; using lexical fallback.', { reason });
  return lexicalRecallContext(floor);
}

/**
 * Prepare one cached query embedding and one Persona sidecar read for a recall.
 * Provider and sidecar failures are intentionally contained at this boundary.
 */
export async function prepareSemanticRecall(
  personaId: string,
  query: string | undefined,
  items: readonly MemoryItem[],
): Promise<SemanticRecallContext> {
  if (!query?.trim()) return semanticFallback('empty_query');

  const settings = await getMemorySettings();
  if (!settings.semanticRecallEnabled) {
    return semanticFallback('disabled', settings.semanticFloor);
  }
  if (!settings.semanticEmbeddingModelId) {
    return semanticFallback('missing_model', settings.semanticFloor);
  }

  // Loading the model service lazily keeps the Persona tool-definition graph
  // independent from model adapters, which themselves load the Flow runtime.
  const [{ modelService }, { getEmbeddingProvider }] = await Promise.all([
    import('@/backend/services/model'),
    import('@/backend/services/model/embeddings'),
  ]);
  const model = await modelService.getModel(settings.semanticEmbeddingModelId);
  if (!model) return semanticFallback('model_not_found', settings.semanticFloor);
  // A cached vector must not let a contextless caller reuse an owner-bound model.
  if (model.ownerCredentialBinding !== undefined) {
    return semanticFallback('owner_bound_model', settings.semanticFloor);
  }
  if (!supportsEmbeddings(model.adapter)) {
    return semanticFallback('unsupported_adapter', settings.semanticFloor);
  }

  try {
    const embeddingStartedAt = performance.now();
    const queryVector = await getMemoryQueryVectorCache().getOrCreate({
      workspaceId: getCurrentWorkspace(),
      provider: model.adapter,
      modelId: model.name,
      dimensions: settings.semanticEmbeddingDimensions,
      query,
    }, async () => {
      const queryEmbedding = await getEmbeddingProvider().embed(model, {
        modelId: model.name,
        text: query,
        dimensions: settings.semanticEmbeddingDimensions,
      });
      if (
        queryEmbedding.vector.length === 0
        || queryEmbedding.vector.length !== queryEmbedding.dimensions
        || !queryEmbedding.vector.every(Number.isFinite)
      ) {
        throw new Error('Embedding provider returned an invalid query vector.');
      }
      return queryEmbedding.vector;
    });
    recordSemanticRecallStage(
      'query_embedding',
      performance.now() - embeddingStartedAt,
    );

    const sidecarStartedAt = performance.now();
    const embeddings = await listPersonaEmbeddings(personaId);
    recordSemanticRecallStage('sidecar_load', performance.now() - sidecarStartedAt);
    if (embeddings.length === 0) recordSemanticRecallFallback('missing_sidecar');

    const scoringStartedAt = performance.now();
    const scores = buildSemanticMemoryScores(
      personaId,
      items,
      embeddings,
      queryVector,
      model.name,
    );
    recordSemanticRecallStage('cosine_scoring', performance.now() - scoringStartedAt);

    return {
      scores,
      floor: settings.semanticFloor,
      lexicalWeight: settings.lexicalWeight,
      semanticWeight: settings.semanticWeight,
    };
  } catch {
    return semanticFallback('embedding_failure', settings.semanticFloor);
  }
}

export async function searchPersonaMemory(
  personaId: string,
  query: MemorySearchQuery = {},
): Promise<MemorySearchResult[]> {
  EnduringAgentIdSchema.parse(personaId);
  const parsed = MemorySearchQuerySchema.parse(query) as MemorySearchQuery;
  const persona = await getPersona(personaId);
  if (!persona) throw new PersonaDomainNotFoundError('Persona', personaId);
  const coreIds = new Set(persona.coreMemoryItemIds ?? []);
  const terms = queryTerms(parsed.query);
  const asOf = parsed.asOf ?? Date.now();
  const reviewOrder = parsed.order === 'review';
  const defaultStatuses: MemoryStatus[] = ['active'];
  const limit = parsed.limit ?? (reviewOrder ? 20 : 50);
  const itemLoadStartedAt = performance.now();
  const items = await listMemoryItems(personaId, {
    statuses: reviewOrder ? ['candidate'] : parsed.statuses ?? defaultStatuses,
    kinds: parsed.kinds?.length ? parsed.kinds : undefined,
    scopes: parsed.scopes?.length ? parsed.scopes : undefined,
    trust: parsed.trust?.length ? parsed.trust : undefined,
    validAt: asOf,
    ids: parsed.coreOnly ? [...coreIds] : undefined,
    // Review order must inspect the complete eligible candidate set before
    // applying top-N. Recall can use the metadata index for term-free queries.
    ...(!reviewOrder && terms.length === 0 ? {
      limit,
      order: 'memory_relevance' as const,
      coreIds: [...coreIds],
    } : {}),
  });
  recordSemanticRecallStage('item_load', performance.now() - itemLoadStartedAt);
  const rankStartedAt = performance.now();
  let ordered: MemorySearchResult[];
  if (reviewOrder) {
    ordered = items
      .filter(item => (
        item.status === 'candidate'
        && item.reviewedAt === undefined
        && (item.expiresAt === undefined || item.expiresAt > asOf)
        && (terms.length === 0 || terms.some(
          term => lowercaseMemoryContent(item).includes(term)
        ))
      ))
      .sort((left, right) => compareMemoryReviewCandidates(left, right, asOf))
      .slice(0, limit)
      .map(item => ({
        item,
        core: coreIds.has(item.id),
        score: memoryReviewScore(item, asOf),
      }));
  } else {
    const semantic = parsed.mode === 'lexical'
      ? lexicalRecallContext()
      : await prepareSemanticRecall(personaId, parsed.query, items);
    const rankingWeights = {
      ...MEMORY_RANKING_WEIGHTS,
      lexicalWeight: semantic.lexicalWeight,
      semanticWeight: semantic.semanticWeight,
    };
    const results: MemorySearchResult[] = [];
    for (const item of items) {
      const content = lowercaseMemoryContent(item);
      const lexicalHit = terms.some(term => content.includes(term));
      const semanticScore = semantic.scores.get(item.id);
      if (terms.length > 0 && !semanticCandidateEligible(lexicalHit, semanticScore, semantic.floor)) continue;
      const core = coreIds.has(item.id);
      results.push({ item, core, score: scoreMemoryCandidate({
        item,
        terms,
        core,
        asOf,
        semantic: semanticScore,
        weights: rankingWeights,
      }) });
    }
    recordSemanticRecallCandidates(items.length, results.length);
    ordered = terms.length === 0 ? results : results.sort((left, right) => (
      right.score - left.score
      || right.item.updatedAt - left.item.updatedAt
      || left.item.id.localeCompare(right.item.id)
    )).slice(0, limit);
  }
  recordSemanticRecallStage('filter_rank', performance.now() - rankStartedAt);
  const conflictIds = [...new Set(ordered.flatMap(
    result => result.item.conflictsWith ?? [],
  ))];
  if (conflictIds.length === 0) return ordered;
  const conflicts = await listMemoryItems(personaId, { ids: conflictIds });
  const conflictsById = new Map(conflicts.map(item => [item.id, item]));
  return ordered.map((result): MemorySearchResult => {
    const hydrated = (result.item.conflictsWith ?? [])
      .filter(id => id !== result.item.id)
      .map(id => conflictsById.get(id))
      .filter((item): item is MemoryItem => item?.personaId === personaId)
      .sort((left, right) => (
        Number(right.status === 'active') - Number(left.status === 'active')
        || right.updatedAt - left.updatedAt
        || left.id.localeCompare(right.id)
      ))
      .slice(0, 5)
      .map((item): MemoryConflictSummary => ({
        id: item.id,
        content: item.content,
        kind: item.kind,
        scope: item.scope,
        status: item.status,
        trust: item.trust,
        confidence: item.confidence,
        importance: item.importance,
        updatedAt: item.updatedAt,
      }));
    return hydrated.length > 0 ? { ...result, conflicts: hydrated } : result;
  });
}

/** A new text takes the place of a note: among the notes always in mind too, and the note becomes its earlier text. */
async function replaceMemoryWithinMutation(
  { persona, activity, updatePersona }: PersonaActivityMutationContext,
  original: MemoryItem,
  text: CorrectMemoryInput,
  options: MemoryMutationOptions,
): Promise<MemoryItem> {
  const invokedByFlow = Boolean(options.executionAuthority);
  const correction = await createMemoryWithinMutation({
    personaId: original.personaId,
    kind: original.kind,
    scope: original.scope,
    status: invokedByFlow ? 'candidate' : 'active',
    content: text.content,
    confidence: text.confidence ?? original.confidence,
    importance: text.importance ?? original.importance,
    sourceRefs: text.sourceRefs,
    trust: invokedByFlow ? 'model_inference' : 'explicit_user',
    ...(text.validFrom !== undefined ? { validFrom: text.validFrom } : {}),
    ...(text.validUntil !== undefined ? { validUntil: text.validUntil } : {}),
    supersedes: [original.id],
  }, options, activity?.id);

  if (correction.status !== 'active') return correction;
  if (persona.coreMemoryItemIds?.includes(original.id)) {
    await updatePersona({
      ...persona,
      coreMemoryItemIds: persona.coreMemoryItemIds.map((id) => (id === original.id ? correction.id : id)),
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    });
  }
  await saveMemoryItem({
    ...original,
    status: 'superseded',
    updatedAt: Math.max(Date.now(), original.updatedAt + 1),
  });
  return correction;
}

/** The note the request names is what the person saw, so what somebody else changed on it since then stays. */
function mergedCorrection(seen: MemoryItem, text: CorrectMemoryInput, newest: MemoryItem): CorrectMemoryInput {
  const { confidence = seen.confidence, importance = seen.importance, content, validFrom, validUntil } = text;
  const part = (note: MemoryItem) => ({
    content: note.content, confidence: note.confidence, importance: note.importance,
    validFrom: note.validFrom, validUntil: note.validUntil,
  });
  const merged = mergeChanges(part(seen), { content, confidence, importance, validFrom, validUntil }, part(newest));
  const fits = merged.validFrom === undefined || merged.validUntil === undefined || merged.validFrom <= merged.validUntil;
  return { sourceRefs: text.sourceRefs, ...merged, ...(fits ? {} : { validFrom, validUntil }) };
}

export async function correctMemory(
  personaId: string,
  memoryId: string,
  input: CorrectMemoryInput,
  options: MemoryMutationOptions = {},
): Promise<MemoryItem> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(memoryId);
  const parsed = CorrectMemoryInputSchema.parse(input) as CorrectMemoryInput;
  return withPersonaDomainMutation(personaId, options, async (context) => {
    assertPersonaMayChangeMemory(context.persona, options);
    const known = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    if (!options.executionAuthority) {
      const newest = currentVersion(known.id, await listMemoryItems(personaId)) ?? known;
      return replaceMemoryWithinMutation(context, newest, mergedCorrection(known, parsed, newest), options);
    }
    if (known.status === 'forgotten') {
      throw new PersonaDomainConflictError('Forgotten memory cannot be corrected in place.');
    }
    if (known.status === 'superseded' || (parsed.expectedUpdatedAt !== undefined && parsed.expectedUpdatedAt !== known.updatedAt)) {
      throw new PersonaDomainConflictError(
        'Memory has already been replaced or changed. Review its current version before correcting it.',
        'memory_changed',
        { currentUpdatedAt: known.updatedAt },
      );
    }
    return replaceMemoryWithinMutation(context, known, parsed, options);
  });
}

export async function activateMemory(
  personaId: string,
  memoryId: string,
  options: MemoryMutationOptions = {},
): Promise<MemoryItem> {
  if (options.executionAuthority) {
    throw new PersonaDomainConflictError('A model-run tool cannot review and activate memory.');
  }
  return withPersonaDomainMutation(personaId, options, async ({ persona, updatePersona }) => {
    const item = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    if (item.status === 'active') return item;
    if (item.status !== 'candidate') {
      throw new PersonaDomainConflictError('Only a candidate MemoryItem can be activated.');
    }
    assertActivationPolicy(item.trust, 'active', { ...options, reviewed: true }, item.sourceRefs.map((ref) => ref.kind));
    const now = Date.now();
    const activated = await saveMemoryItem({
      ...item,
      status: 'active',
      reviewedAt: now,
      updatedAt: Math.max(now, item.updatedAt + 1),
    });
    const supersededIds = new Set(item.supersedes ?? []);
    if (supersededIds.size > 0) {
      const nextCore = (persona.coreMemoryItemIds ?? []).filter((id) => !supersededIds.has(id));
      if (nextCore.length !== (persona.coreMemoryItemIds ?? []).length) {
        await updatePersona({
          ...persona,
          coreMemoryItemIds: nextCore,
          updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
        });
      }
      for (const id of supersededIds) {
        const prior = await getMemoryItem(personaId, id);
        if (prior?.personaId === personaId && prior.status !== 'forgotten') {
          await saveMemoryItem({
            ...prior,
            status: 'superseded',
            updatedAt: Math.max(Date.now(), prior.updatedAt + 1),
          });
        }
      }
    }
    return activated;
  });
}

export async function forgetMemory(
  personaId: string,
  memoryId: string,
  options: PersonaDomainMutationOptions = {},
): Promise<MemoryItem> {
  return withPersonaDomainMutation(personaId, options, async ({ persona, updatePersona }) => {
    assertPersonaMayChangeMemory(persona, options);
    const item = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    if (item.status === 'forgotten') return item;
    if (persona.coreMemoryItemIds?.includes(item.id)) {
      await updatePersona({
        ...persona,
        coreMemoryItemIds: persona.coreMemoryItemIds.filter((id) => id !== item.id),
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      });
    }
    return saveMemoryItem({
      ...item,
      status: 'forgotten',
      updatedAt: Math.max(Date.now(), item.updatedAt + 1),
    });
  });
}

/**
 * Brings back a note, and answers with the note that says its text from now on. An earlier text takes the place
 * of the one that replaced it. A note dropped by a decision comes back with the question. A forgotten note was
 * looked at by the person who brings it back, so it is remembered from now on; with `toReview`, and for text
 * from outside, it goes back to the notes that wait for a look.
 */
export async function restoreMemory(
  personaId: string,
  memoryId: string,
  options: PersonaDomainMutationOptions & { toReview?: boolean } = {},
): Promise<MemoryItem> {
  if (options.executionAuthority) {
    throw new PersonaDomainConflictError('A model-run tool cannot bring back forgotten memory.');
  }
  return withPersonaDomainMutation(personaId, options, async (context) => {
    const item = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    if (item.status !== 'forgotten' && item.status !== 'superseded') return item;
    const { lifecycleReason: _reason, ...kept } = item;
    const now = Date.now();
    const updatedAt = Math.max(now, item.updatedAt + 1);
    if (item.status === 'superseded') {
      const decision = item.conflictResolutions?.find(({ winnerId }) => winnerId !== undefined && winnerId !== item.id);
      if (decision) {
        await takeBackDecision(context, decision);
        return requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
      }
      const notes = await listMemoryItems(personaId);
      const current = currentVersion(item.id, notes);
      if (current && (current.status === 'active' || current.status === 'candidate') && item.trust !== 'external_untrusted') {
        return replaceMemoryWithinMutation(context, current, {
          content: item.content,
          confidence: item.confidence,
          importance: item.importance,
          validFrom: item.validFrom,
          validUntil: item.validUntil,
          sourceRefs: [{ kind: 'user_statement', id: `brought-back-${item.id}`, observedAt: now }],
        }, options);
      }
      await saveMemoryItems(personaId, notes.filter(({ supersedes }) => supersedes?.includes(item.id)).map((note) => ({
        ...withIds(note, 'supersedes', note.supersedes!.filter((id) => id !== item.id)),
        updatedAt: Math.max(now, note.updatedAt + 1),
      })));
    }
    return saveMemoryItem(options.toReview || item.trust === 'external_untrusted'
      ? { ...kept, status: 'candidate', expiresAt: reviewDeadline(now, await getMemorySettings()), updatedAt }
      : { ...kept, status: 'active', reviewedAt: now, updatedAt });
  });
}

export async function pinMemoryToCore(
  personaId: string,
  memoryId: string,
  options: PersonaDomainMutationOptions = {},
): Promise<MemoryItem[]> {
  return withPersonaDomainMutation(personaId, options, async ({ persona, updatePersona }) => {
    assertPersonaMayChangeMemory(persona, options);
    const item = requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    if (item.status !== 'active' || (item.trust !== 'explicit_user' && item.trust !== 'verified_tool')) {
      throw new PersonaDomainConflictError('Core memory requires active explicit-user or verified-tool trust.');
    }
    const ids = [...new Set([...(persona.coreMemoryItemIds ?? []), item.id])];
    const role = await getRoleVersion(persona.roleVersionId);
    const maxItems = role?.defaults?.memory?.coreMemoryMaxItems ?? 32;
    if (ids.length > maxItems) {
      throw new PersonaDomainConflictError(
        `Core memory is limited to ${maxItems} items.`,
        'core_memory_capacity',
        {
          maxCoreItems: maxItems,
          currentCoreItems: persona.coreMemoryItemIds?.length ?? 0,
        },
      );
    }
    if (ids.length !== (persona.coreMemoryItemIds ?? []).length) {
      await updatePersona({
        ...persona,
        coreMemoryItemIds: ids,
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      });
    }
    const byId = new Map((await listMemoryItems(personaId, { ids })).map((memory) => [memory.id, memory]));
    return ids.map((id) => byId.get(id)).filter((memory): memory is MemoryItem => Boolean(memory));
  });
}

export async function unpinMemoryFromCore(
  personaId: string,
  memoryId: string,
  options: PersonaDomainMutationOptions = {},
): Promise<MemoryItem[]> {
  return withPersonaDomainMutation(personaId, options, async ({ persona, updatePersona }) => {
    assertPersonaMayChangeMemory(persona, options);
    requireOwnedMemory(await getMemoryItem(personaId, memoryId), personaId, memoryId);
    const ids = (persona.coreMemoryItemIds ?? []).filter((id) => id !== memoryId);
    if (ids.length !== (persona.coreMemoryItemIds ?? []).length) {
      await updatePersona({
        ...persona,
        coreMemoryItemIds: ids,
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      });
    }
    const byId = new Map((await listMemoryItems(personaId, { ids })).map((memory) => [memory.id, memory]));
    return ids.map((id) => byId.get(id)).filter((memory): memory is MemoryItem => Boolean(memory));
  });
}

export async function getCoreMemory(personaId: string): Promise<MemoryItem[]> {
  const persona = await getPersona(personaId);
  if (!persona) throw new PersonaDomainNotFoundError('Persona', personaId);
  const coreMemoryItemIds = persona.coreMemoryItemIds ?? [];
  if (coreMemoryItemIds.length === 0) return [];

  const byId = new Map((await listMemoryItems(personaId, { ids: coreMemoryItemIds })).map((memory) => [memory.id, memory]));
  return coreMemoryItemIds
    .map((id) => byId.get(id))
    .filter((item): item is MemoryItem => Boolean(item));
}
