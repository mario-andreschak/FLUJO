import { setImmediate } from 'node:timers/promises';

import type {
  MemoryItem,
  MemorySourceRef,
  MemoryTrust,
} from '@/shared/types/enduringAgent';

import {
  contentShingles,
  jaccardSimilarity,
  MEMORY_DEDUP_SETTINGS,
  normaliseMemoryContent,
} from './memoryRanking';
import { lexicalRelationScorer } from './memorySimilarity';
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

function saysTheSame(left: MemoryItem, right: MemoryItem): boolean {
  return !left.conflictsWith?.includes(right.id)
    && !right.conflictsWith?.includes(left.id)
    && lexicalRelationScorer.score(left.content, right.content, 0).relation !== 'contradict';
}

/** jaccardSimilarity(a, b) >= threshold, given up as soon as too many shingles of `a` are missing in `b`. */
function reachesThreshold(a: Set<string>, b: Set<string>, threshold: number): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let mayMiss = a.size - (threshold * (a.size + b.size)) / (1 + threshold) + 1e-9;
  if (mayMiss < 0) return false;
  for (const shingle of a) {
    if (!b.has(shingle) && (mayMiss -= 1) < 0) return false;
  }
  return jaccardSimilarity(a, b) >= threshold;
}

/**
 * Find connected components of active near-duplicates. Components never cross
 * Persona, kind, or scope boundaries, and never join notes that contradict
 * each other. Pairs in which neither note changed after `comparedUntil` were
 * compared before and are skipped; other work gets its turn in between.
 */
export async function findMemoryDuplicateComponents(
  memories: readonly MemoryItem[],
  comparedUntil = -1,
): Promise<MemoryItem[][]> {
  const active = memories.filter((item) => item.status === 'active');
  const isNew = (note: MemoryItem) => note.updatedAt > comparedUntil;
  if (!active.some(isNew)) return [];

  let turnStartedAt = performance.now();
  const giveWay = async () => {
    if (performance.now() - turnStartedAt < 20) return;
    await setImmediate();
    turnStartedAt = performance.now();
  };
  const groups = new Map<string, Array<{ note: MemoryItem; shingles: Set<string> }>>();
  for (const note of active) {
    const key = JSON.stringify([note.personaId, note.kind, note.scope]);
    const entry = { note, shingles: contentShingles(normaliseMemoryContent(note.content)) };
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
    await giveWay();
  }

  const componentOf = new Map<MemoryItem, MemoryItem[]>();
  for (const group of groups.values()) {
    for (const { note, shingles } of group) {
      if (!isNew(note)) continue;
      for (const other of group) {
        if (other.note === note || (isNew(other.note) && other.note.id > note.id)) continue;
        const own = componentOf.get(note) ?? [note];
        if (
          own.includes(other.note)
          || !reachesThreshold(shingles, other.shingles, MEMORY_DEDUP_SETTINGS.nearDuplicateThreshold)
          || !saysTheSame(note, other.note)
        ) continue;
        const joined = [...own, ...(componentOf.get(other.note) ?? [other.note])];
        for (const member of joined) componentOf.set(member, joined);
      }
      await giveWay();
    }
  }
  return [...new Set(componentOf.values())]
    .map((component) => component.sort((a, b) => a.id.localeCompare(b.id)))
    .sort((a, b) => a[0].id.localeCompare(b[0].id));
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
