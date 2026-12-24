import {
  buildReinforcedMemoryItem,
  findMemoryDuplicateComponents,
  normalizeAndDeduplicateMemorySourceRefs,
  selectMemoryDuplicateSurvivor,
} from '@/backend/services/enduringAgents/memoryDeduplication';
import {
  contentShingles,
  jaccardSimilarity,
  MEMORY_DEDUP_SETTINGS,
  normaliseMemoryContent,
} from '@/backend/services/enduringAgents/memoryRanking';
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
  it('builds transitive connected components', async () => {
    const original = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWX';
    const middle = `${original.slice(0, 10)}0${original.slice(11)}`;
    const tail = `${middle.slice(0, 30)}1${middle.slice(31)}`;

    const result = await findMemoryDuplicateComponents([
      memory('a', original),
      memory('b', middle),
      memory('c', tail),
    ]);

    expect(result.map((component) => component.map((item) => item.id)))
      .toEqual([['a', 'b', 'c']]);
  });

  it('does not join inactive records or records from different kind/scope groups', async () => {
    const content = 'the release branch is stable';
    const result = await findMemoryDuplicateComponents([
      memory('active-a', content),
      memory('active-b', content),
      memory('forgotten', content, { status: 'forgotten' }),
      memory('episodic', content, { kind: 'episodic' }),
      memory('activity', content, { scope: 'activity' }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].map((item) => item.id)).toEqual(['active-a', 'active-b']);
  });

  it('never joins notes that contradict each other, whether linked or recognized', async () => {
    const invoice = (days: number) => `Every invoice of this customer is archived after ${days} days in the shared folder.`;
    const result = await findMemoryDuplicateComponents([
      memory('seven-a', invoice(7)),
      memory('seven-b', invoice(7)),
      memory('eight', invoice(8)),
      memory('linked-a', 'the release branch is stable', { conflictsWith: ['linked-b'] }),
      memory('linked-b', 'the release branch is stable'),
    ]);

    expect(result.map((component) => component.map((item) => item.id))).toEqual([['seven-a', 'seven-b']]);
  });

  it('compares only what changed since the last look', async () => {
    const content = 'the release branch is stable';
    const notes = [memory('a', content), memory('b', content), memory('c', 'the weekly summary goes to the customer')];

    expect(await findMemoryDuplicateComponents(notes, NOW)).toEqual([]);
    const again = [...notes, memory('d', content, { updatedAt: NOW + 1 })];
    expect((await findMemoryDuplicateComponents(again, NOW)).map((component) => component.map((item) => item.id)))
      .toEqual([['a', 'b', 'd']]);
  });

  it('finds exactly what comparing every pair finds', async () => {
    let seed = 7;
    const next = (below: number) => { seed = (seed * 48271) % 0x7fffffff; return seed % below; };
    const words = ['release', 'branch', 'customer', 'invoice', 'folder', 'weekly', 'summary', 'deploy', 'server', 'budget'];
    const base = Array.from({ length: 25 }, () => Array.from({ length: 3 + next(12) }, () => words[next(words.length)]));
    const notes = Array.from({ length: 300 }, (_, index) => {
      const text = [...base[next(base.length)]];
      if (next(3) > 0) text[next(text.length)] = words[next(words.length)];
      return memory(`note-${String(index).padStart(3, '0')}`, text.join(' '));
    });
    const sets = notes.map(note => contentShingles(normaliseMemoryContent(note.content)));
    const expected = notes.map((_, index) => index);
    for (let left = 0; left < notes.length; left += 1) {
      for (let right = left + 1; right < notes.length; right += 1) {
        if (jaccardSimilarity(sets[left], sets[right]) < MEMORY_DEDUP_SETTINGS.nearDuplicateThreshold) continue;
        const [keep, replace] = [expected[left], expected[right]];
        expected.forEach((component, index) => { if (component === replace) expected[index] = keep; });
      }
    }
    const groups = new Map<number, string[]>();
    expected.forEach((component, index) => groups.set(component, [...(groups.get(component) ?? []), notes[index].id]));

    expect((await findMemoryDuplicateComponents(notes)).map(component => component.map(item => item.id)))
      .toEqual([...groups.values()].filter(ids => ids.length > 1).sort((a, b) => a[0].localeCompare(b[0])));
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
