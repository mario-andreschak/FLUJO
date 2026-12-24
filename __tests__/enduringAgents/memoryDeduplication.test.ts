import {
  buildReinforcedMemoryItem,
  findMemoryDuplicateGroups,
  normalizeAndDeduplicateMemorySourceRefs,
  selectMemoryDuplicateSurvivor,
} from '@/backend/services/enduringAgents/memoryDeduplication';
import type { MemoryItem } from '@/shared/types/enduringAgent';

const NOW = 10_000;

function memory(id: string, content: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    schemaVersion: 1,
    id,
    personaId: 'persona-1',
    kind: 'semantic',
    scope: 'persona',
    status: 'active',
    content,
    confidence: 0.5,
    importance: 0.5,
    sourceRefs: [{ kind: 'user_statement', id: `source-${id}`, observedAt: NOW }],
    trust: 'explicit_user',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('memory duplicate helpers (issue #465)', () => {
  const ids = (groups: MemoryItem[][]) => groups.map((group) => group.map((item) => item.id));

  it('groups active notes of one kind, scope and time that say the same', () => {
    const content = 'The release branch is stable.';
    expect(ids(findMemoryDuplicateGroups([
      memory('b', 'the release  branch is stable'),
      memory('a', content),
      memory('forgotten', content, { status: 'forgotten' }),
      memory('episodic', content, { kind: 'episodic' }),
      memory('activity', content, { scope: 'activity' }),
      memory('only-in-may', content, { validFrom: 5, validUntil: 6 }),
    ]))).toEqual([['a', 'b']]);
  });

  it.each([
    ['The customer Meyer wants all invoices as PDF by mail every Monday.', 'The customer Huber wants all invoices as PDF by mail every Monday.'],
    ['Meyer pays the invoices of the whole project for Huber.', 'Huber pays the invoices of the whole project for Meyer.'],
    ['The report for this customer is always written in C++.', 'The report for this customer is always written in C#.'],
    ['Every invoice is archived after 7 days in the shared folder.', 'Every invoice is archived after some days in the shared folder.'],
  ])('keeps notes apart that differ in one thing: %s', (first, second) => {
    expect(findMemoryDuplicateGroups([memory('a', first), memory('b', second)])).toEqual([]);
  });

  it('never joins notes stored as contradicting each other, also not through a third one', () => {
    const content = 'the release branch is stable';
    expect(ids(findMemoryDuplicateGroups([
      memory('a', content, { conflictsWith: ['c'] }),
      memory('b', content),
      memory('c', content),
    ]))).toEqual([['a', 'b']]);
  });

  it('selects a survivor by core pin, trust, confidence, importance, age, then ID', () => {
    const component = [
      memory('older', 'same', { createdAt: 5, confidence: 0.9 }),
      memory('pinned', 'same', {
        trust: 'external_untrusted',
        confidence: 0.1,
        importance: 0.1,
        createdAt: 20,
      }),
    ];

    expect(selectMemoryDuplicateSurvivor(component, new Set(['pinned'])).id).toBe('pinned');
    expect(selectMemoryDuplicateSurvivor(component, new Set()).id).toBe('older');
  });

  it('normalizes and deduplicates provenance while retaining the oldest observation', () => {
    const refs = normalizeAndDeduplicateMemorySourceRefs([
      { kind: 'user_statement', id: 'source', observedAt: 20 },
      { kind: 'user_statement', id: 'source', observedAt: 10 },
    ], NOW);

    expect(refs).toHaveLength(1);
    expect(refs[0].observedAt).toBe(10);
  });

  it('reinforces once, caps numeric fields, and keeps trust when policy rejects an upgrade', () => {
    const survivor = memory('survivor', 'same', {
      confidence: 0.98,
      importance: 0.99,
      trust: 'model_inference',
    });
    const reinforced = buildReinforcedMemoryItem(survivor, {
      now: NOW + 1,
      incomingTrust: 'explicit_user',
      incomingSourceRefs: survivor.sourceRefs,
      canUpgradeTrust: () => false,
    });

    expect(reinforced.confidence).toBe(1);
    expect(reinforced.importance).toBe(1);
    expect(reinforced.trust).toBe('model_inference');
    expect(reinforced.sourceRefs).toHaveLength(1);
    expect(reinforced.updatedAt).toBe(NOW + 1);
  });
});
