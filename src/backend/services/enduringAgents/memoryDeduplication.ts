import type {
  MemoryItem,
  MemorySourceRef,
  MemoryTrust,
} from '@/shared/types/enduringAgent';

import { MEMORY_DEDUP_SETTINGS } from './memoryRanking';
import { normalizeMemorySourceRefs } from './provenance';

export const MEMORY_BACKFILL_VERSION = 1 as const;

const TRUST_RANK: Record<MemoryTrust, number> = {
  explicit_user: 4,
  verified_tool: 3,
  model_inference: 2,
  external_untrusted: 1,
};

export interface ReinforceMemoryItemOptions {
  now: number;
  incomingTrust: MemoryTrust;
  incomingSourceRefs: readonly MemorySourceRef[];
  canUpgradeTrust?: (trust: MemoryTrust) => boolean;
}

function sourceRefIdentity(ref: MemorySourceRef): string {
  return JSON.stringify([
    ref.kind,
    ref.id,
    ref.messageId ?? null,
    ref.uri ?? null,
    ref.workspaceId ?? null,
    ref.producer ?? null,
    ref.contentDigest ?? null,
  ]);
}

/** Normalize evidence and collapse exact references while retaining the oldest observation. */
export function normalizeAndDeduplicateMemorySourceRefs(
  refs: readonly MemorySourceRef[],
  now: number,
): MemorySourceRef[] {
  const result: MemorySourceRef[] = [];
  const indexes = new Map<string, number>();

  for (const ref of normalizeMemorySourceRefs(refs, { now })) {
    const key = sourceRefIdentity(ref);
    const existingIndex = indexes.get(key);
    if (existingIndex === undefined) {
      indexes.set(key, result.length);
      result.push(ref);
      continue;
    }

    const existing = result[existingIndex];
    if ((ref.observedAt ?? now) < (existing.observedAt ?? now)) {
      result[existingIndex] = ref;
    }
  }

  return result;
}

/** How many conversations or pieces of work a note comes from; repeating it inside one counts once. */
export function countMemorySightings(refs: readonly MemorySourceRef[]): number {
  const evidence = refs.filter(ref => ref.kind !== 'activity' || ref.uri);
  return new Set((evidence.length > 0 ? evidence : refs).map(ref => ref.uri ?? ref.id)).size;
}

/**
 * Shared issue #450 reinforcement calculation. Persistence remains at the caller's
 * mutation boundary.
 */
export function buildReinforcedMemoryItem(
  survivor: MemoryItem,
  options: ReinforceMemoryItemOptions,
): MemoryItem {
  let trust = survivor.trust;
  if (
    TRUST_RANK[options.incomingTrust] > TRUST_RANK[survivor.trust]
    && (options.canUpgradeTrust?.(options.incomingTrust) ?? true)
  ) {
    trust = options.incomingTrust;
  }

  const sourceRefs = normalizeAndDeduplicateMemorySourceRefs(
    [...survivor.sourceRefs, ...options.incomingSourceRefs],
    options.now,
  ).slice(0, MEMORY_DEDUP_SETTINGS.maxSourceRefsPerItem);

  return {
    ...survivor,
    confidence: Math.min(
      1,
      survivor.confidence + MEMORY_DEDUP_SETTINGS.confidenceReinforcementStep,
    ),
    importance: Math.min(
      1,
      survivor.importance + MEMORY_DEDUP_SETTINGS.importanceReinforcementStep,
    ),
    trust,
    sourceRefs,
    updatedAt: Math.max(options.now, survivor.updatedAt + 1),
  };
}

/**
 * Equal only for notes that say the same with the same words in the same order,
 * for the same time. One other word can be another customer, place or number, so
 * a note is never given up for one that is merely similar.
 */
export function memoryStatementKey(note: MemoryItem): string {
  const words = note.content
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.,;:!?。]+(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return JSON.stringify([note.personaId, note.kind, note.scope, note.validFrom, note.validUntil, words]);
}

/** Groups of active notes that say the same; notes stored as contradicting each other never share one. */
export function findMemoryDuplicateGroups(memories: readonly MemoryItem[]): MemoryItem[][] {
  const groupsByStatement = new Map<string, MemoryItem[][]>();
  const active = memories
    .filter((item) => item.status === 'active')
    .sort((left, right) => left.id.localeCompare(right.id));
  for (const note of active) {
    const key = memoryStatementKey(note);
    const groups = groupsByStatement.get(key) ?? [];
    const group = groups.find((members) => members.every((member) => (
      !member.conflictsWith?.includes(note.id) && !note.conflictsWith?.includes(member.id)
    )));
    if (group) group.push(note);
    else groups.push([note]);
    groupsByStatement.set(key, groups);
  }
  return [...groupsByStatement.values()].flat().filter((group) => group.length > 1);
}

/** Pick the same survivor regardless of input or filesystem enumeration order. */
export function selectMemoryDuplicateSurvivor(
  component: readonly MemoryItem[],
  coreMemoryItemIds: ReadonlySet<string>,
): MemoryItem {
  if (component.length === 0) {
    throw new Error('Cannot select a survivor from an empty duplicate component.');
  }

  return [...component].sort((left, right) => (
    Number(coreMemoryItemIds.has(right.id)) - Number(coreMemoryItemIds.has(left.id))
    || TRUST_RANK[right.trust] - TRUST_RANK[left.trust]
    || right.confidence - left.confidence
    || right.importance - left.importance
    || left.createdAt - right.createdAt
    || left.id.localeCompare(right.id)
  ))[0];
}

export function highestPermittedMemoryTrust(
  memories: readonly MemoryItem[],
  fallback: MemoryTrust,
  isPermitted: (trust: MemoryTrust) => boolean,
): MemoryTrust {
  const trusts = [...new Set(memories.map((item) => item.trust))]
    .sort((left, right) => TRUST_RANK[right] - TRUST_RANK[left]);
  return trusts.find(isPermitted) ?? fallback;
}
