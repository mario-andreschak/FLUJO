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

/** One spelling for what can be typed in several ways without saying anything else. */
export function oneSpelling(content: string): string {
  return content
    .normalize('NFC')
    .replace(/[\uFF01-\uFF5E]/g, (wide) => wide.normalize('NFKC'))
    .replace(/«([^«»]*)»|»([^«»]*)«/g, (_, inner, turned) => `"${(inner ?? turned).trim()}"`)
    .replace(/[‘’‚‹›『』]/g, "'")
    .replace(/[“”„«»「」]/g, '"')
    .replace(/[‐‑–—−]/g, '-')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ (?=[%:;!?\p{scx=Han}])|(?<=\p{scx=Han}) /gu, '')
    .replace(/[.。]$/, '')
    .replace(/^\p{Lu}(?=[\p{Ll} ])/u, (first) => first.toLowerCase());
}

type MemoryStatement = Pick<MemoryItem, 'kind' | 'scope' | 'content' | 'validFrom' | 'validUntil'>;

/**
 * Equal only for notes that say the same with the same words in the same order,
 * for the same time. One other word, digit, sign, accent, comma or capital letter
 * can be another customer, amount or the opposite, in any language, so a note is
 * never given up for one that is merely similar.
 */
export function memoryStatementKey(note: MemoryStatement): string {
  return JSON.stringify([note.kind, note.scope, note.validFrom, note.validUntil, oneSpelling(note.content)]);
}

/** The confirmed note that already says what a new one says, the newest if there are several. */
export function findConfirmedSameNote<
  T extends MemoryStatement & Pick<MemoryItem, 'id' | 'status' | 'updatedAt'>,
>(notes: readonly T[], incoming: MemoryStatement): T | undefined {
  const statement = memoryStatementKey(incoming);
  return notes
    .filter((note) => note.status === 'active' && memoryStatementKey(note) === statement)
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))[0];
}

/** What an agent is told when notes may say the same already. It decides whether its note is another one. */
export function describeNotesAlike(alike: readonly Pick<MemoryItem, 'id' | 'content' | 'status'>[]) {
  return {
    proposed: false,
    outcome: 'may_be_noted_already',
    message: 'Nothing was saved yet, because these notes may say it already. When one of them does, leave it. When it needs a change, call remember with its id as note_id and the whole new text. When yours is about something else, call remember with is_another_note: true.',
    notes: alike.map(({ id, content, status }) => ({ id, content, ...(status === 'candidate' ? { waits_for_user: true } : {}) })),
  };
}

/** What an agent is told about a note it proposed. */
export function describeProposedMemory(
  note: { readonly status: string },
  isNew: boolean,
): { proposed: boolean; outcome: string; message: string } {
  if (isNew) {
    return {
      proposed: true,
      outcome: 'waits_for_review',
      message: 'Noted. It counts once the user keeps it: FLUJO shows it to them now. Say just that, and do not promise that you will know it next time.',
    };
  }
  return {
    proposed: false,
    outcome: note.status === 'active' ? 'already_confirmed' : 'already_waiting',
    message: note.status === 'active'
      ? 'No new note was saved: a note that counts already says exactly this.'
      : 'No new note was saved: a note that says exactly this already waits for the user to keep it.',
  };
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
