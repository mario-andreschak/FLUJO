import type { MemoryItem, MemoryTrust } from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';

import { withPersonaDomainMutation } from './domainMutation';
import {
  buildReinforcedMemoryItem,
  highestPermittedMemoryTrust,
  MEMORY_BACKFILL_VERSION,
  normalizeAndDeduplicateMemorySourceRefs,
  selectMemoryDuplicateSurvivor,
} from './memoryDeduplication';
import { assertActivationPolicy } from './memoryKernel';
import { MEMORY_DEDUP_SETTINGS } from './memoryRanking';
import { getMemoryItem, saveMemoryItem, saveMemoryItems } from './store';

const log = createLogger('backend/services/enduringAgents/memoryBackfill');

function reinforcedSurvivor(survivor: MemoryItem, component: readonly MemoryItem[], now: number): MemoryItem | null {
  const sourceRefs = normalizeAndDeduplicateMemorySourceRefs(component.flatMap((item) => item.sourceRefs), now);
  if (sourceRefs.length > MEMORY_DEDUP_SETTINGS.maxSourceRefsPerItem) return null;

  const canUseTrust = (trust: MemoryTrust): boolean => {
    try {
      assertActivationPolicy(trust, survivor.status, { reviewed: true }, sourceRefs.map((ref) => ref.kind));
      return true;
    } catch {
      return false;
    }
  };
  const memberIds = new Set(component.map((item) => item.id));
  const { conflictsWith: _own, ...reinforced } = buildReinforcedMemoryItem(survivor, {
    now,
    incomingTrust: highestPermittedMemoryTrust(component, survivor.trust, canUseTrust),
    incomingSourceRefs: sourceRefs,
    canUpgradeTrust: canUseTrust,
  });
  const conflictsWith = [...new Set(component.flatMap((item) => item.conflictsWith ?? []))]
    .filter((id) => !memberIds.has(id))
    .sort();
  return {
    ...reinforced,
    ...(conflictsWith.length > 0 ? { conflictsWith } : {}),
    sourceRefs,
    backfillMerge: {
      version: MEMORY_BACKFILL_VERSION,
      memberIds: [...new Set([...(survivor.backfillMerge?.memberIds ?? []), ...memberIds])].sort(),
      mergedAt: now,
    },
  };
}

/**
 * Merge notes that say the same into one of them, under one short Persona lock.
 * Returns how many were retired; 0 when one of them changed since it was read.
 */
export async function mergeDuplicateMemories(
  personaId: string,
  found: readonly MemoryItem[],
  now: number,
): Promise<number> {
  return withPersonaDomainMutation(personaId, {}, async ({ persona, updatePersona }) => {
    const current = await Promise.all(found.map((item) => getMemoryItem(personaId, item.id)));
    const component = current.filter((item, index): item is MemoryItem => item?.updatedAt === found[index].updatedAt);
    if (component.length !== found.length) return 0;

    const coreIds = persona.coreMemoryItemIds ?? [];
    const survivor = selectMemoryDuplicateSurvivor(component, new Set(coreIds));
    const siblings = component.filter((item) => item.id !== survivor.id);
    const mergedBefore = survivor.backfillMerge?.memberIds ?? [];

    if (!component.every((item) => mergedBefore.includes(item.id))) {
      const reinforced = reinforcedSurvivor(survivor, component, now);
      if (!reinforced) {
        log.warn('Notes that say the same stay separate because together they name too many sources.', {
          personaId,
          memberIds: component.map((item) => item.id),
        });
        return 0;
      }
      await saveMemoryItem(reinforced);
    }

    const siblingIds = new Set(siblings.map((item) => item.id));
    if (coreIds.some((id) => siblingIds.has(id))) {
      await updatePersona({
        ...persona,
        coreMemoryItemIds: coreIds.filter((id) => !siblingIds.has(id)),
        updatedAt: Math.max(now, persona.updatedAt + 1),
      });
    }

    // Retired only after the survivor is durable: a retry recognizes its marker
    // and completes this step without a second reinforcement.
    await saveMemoryItems(personaId, siblings.map(({ backfillMerge: _earlierMerge, ...sibling }) => ({
      ...sibling,
      status: 'forgotten',
      backfillMergedInto: survivor.id,
      updatedAt: Math.max(now, sibling.updatedAt + 1),
    })));
    return siblings.length;
  });
}
