import { performance } from 'perf_hooks';

import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { findMemoryDuplicateComponents } from '@/backend/services/enduringAgents/memoryDeduplication';
import { sweepMemoryCandidates } from '@/backend/services/enduringAgents/memoryLifecycle';
import { _clearPersonaRecordCache } from '@/backend/services/enduringAgents/personaRecordCache';
import {
  getMailboxIndex,
  getMemoryIndex,
} from '@/backend/services/enduringAgents/indexing';
import {
  listMemoryItems,
  listPersonaMailboxItems,
  saveMemoryItems,
} from '@/backend/services/enduringAgents/store';
import {
  ENDURING_AGENT_SCHEMA_VERSION,
  type MemoryItem,
  MemoryItemSchema,
  PersonaMailboxItemSchema,
} from '@/shared/types/enduringAgent';
import { saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

const describePerf = process.env.FLUJO_PERF_TESTS === '1' ? describe : describe.skip;
const SAMPLE_COUNT = 30;

function p95(samples: readonly number[]): number {
  return [...samples].sort((left, right) => left - right)[Math.ceil(samples.length * 0.95) - 1];
}

async function seedInBatches(
  count: number,
  create: (index: number) => Promise<void>,
): Promise<void> {
  const batchSize = 250;
  for (let start = 0; start < count; start += batchSize) {
    await Promise.all(
      Array.from(
        { length: Math.min(batchSize, count - start) },
        (_, offset) => create(start + offset),
      ),
    );
  }
}

describePerf('Persona record index performance (opt-in)', () => {
  jest.setTimeout(600_000);

  it('compares 5k different notes of one Persona without holding up other work', async () => {
    const words = 'release branch customer invoice folder weekly summary deploy server budget green water table paper'.split(' ');
    let seed = 7;
    const word = () => { seed = (seed * 48271) % 0x7fffffff; return words[seed % words.length]; };
    const notes = Array.from({ length: 5_000 }, (_, index): MemoryItem => ({
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
      id: `note_${index}`,
      personaId: 'persona_0',
      kind: 'semantic',
      scope: 'persona',
      status: 'active',
      content: Array.from({ length: 12 }, word).join(' '),
      confidence: 1,
      importance: 0.5,
      sourceRefs: [{ kind: 'user_statement', id: 'source' }],
      trust: 'explicit_user',
      createdAt: 1,
      updatedAt: index,
    }));
    let longestWait = 0;
    let lastTurn = performance.now();
    const ticker = setInterval(() => {
      longestWait = Math.max(longestWait, performance.now() - lastTurn);
      lastTurn = performance.now();
    }, 1);
    const startedAt = performance.now();
    await findMemoryDuplicateComponents(notes);
    const all = Math.round(performance.now() - startedAt);
    clearInterval(ticker);
    const onlyNewStartedAt = performance.now();
    await findMemoryDuplicateComponents(notes, 4_998);
    const oneNew = Math.round(performance.now() - onlyNewStartedAt);
    process.stdout.write(`duplicate search: ${JSON.stringify({ all, longestWait: Math.round(longestWait), oneNew })}\n`);
    expect(longestWait).toBeLessThan(250);
    expect(oneNew).toBeLessThan(2_000);
  });

  it('looks after 20k notes of 200 Personas in short steps and costs almost nothing when nothing changed', async () => {
    await runWithWorkspace(`memory-upkeep-perf-${process.pid}`, async () => {
      const { persona } = await createPersonaFromRole({ name: 'Mnemo', idempotencyKey: 'memory-upkeep-perf' });
      const personaIds = Array.from({ length: 200 }, (_, index) => `persona_${String(index).padStart(3, '0')}`);
      for (const id of personaIds) await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, id, { ...persona, id });
      const now = Date.now();
      for (const personaId of personaIds) {
        await saveMemoryItems(personaId, Array.from({ length: 100 }, (_, index): MemoryItem => ({
          schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
          id: `${personaId}_memory_${index}`,
          personaId,
          kind: 'semantic',
          scope: 'persona',
          status: index % 2 === 0 ? 'candidate' : 'active',
          content: `Memory ${index} of ${personaId}`,
          confidence: 1,
          importance: 0.5,
          sourceRefs: [{ kind: 'user_statement', id: `source-${index}` }],
          trust: 'explicit_user',
          ...(index % 2 === 0 ? { expiresAt: now + 1_000_000 } : {}),
          createdAt: 1,
          updatedAt: index + 1,
        })));
      }
      const timed = async (at: number) => {
        const startedAt = performance.now();
        const stats = await sweepMemoryCandidates(at);
        return { ms: Math.round(performance.now() - startedAt), expired: stats.expired };
      };
      const first = await timed(now);
      const quiet = await timed(now);
      _clearPersonaRecordCache();
      const quietAfterRestart = await timed(now);
      const everythingDue = await timed(now + 2_000_000);
      process.stdout.write(`memory upkeep: ${JSON.stringify({ first, quiet, quietAfterRestart, everythingDue })}\n`);
      expect(everythingDue.expired).toBe(10_000);
      expect(quiet.ms).toBeLessThan(250);
      expect(quietAfterRestart.ms).toBeLessThan(250);
    });
  });

  it('keeps 50k-memory warm Persona reads below the reference p95', async () => {
    await runWithWorkspace(`memory-index-perf-${process.pid}`, async () => {
      await seedInBatches(50_000, async (index) => {
        const personaId = `persona_${index % 10}`;
        const id = `memory_${String(index).padStart(5, '0')}`;
        await saveCollectionItem(
          ENDURING_AGENT_COLLECTIONS.memoryItems,
          id,
          MemoryItemSchema.parse({
            schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
            id,
            personaId,
            kind: 'semantic',
            scope: 'persona',
            status: 'active',
            content: `Memory ${id}`,
            confidence: 1,
            importance: index / 50_000,
            sourceRefs: [{ kind: 'user_statement', id: `source-${id}` }],
            trust: 'explicit_user',
            createdAt: 1,
            updatedAt: index + 1,
          }),
        );
      });
      await getMemoryIndex();
      await listMemoryItems('persona_0', {
        statuses: ['active'],
        limit: 50,
        order: 'memory_relevance',
      });

      const samples: number[] = [];
      for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
        const startedAt = performance.now();
        const result = await listMemoryItems('persona_0', {
          statuses: ['active'],
          limit: 50,
          order: 'memory_relevance',
        });
        samples.push(performance.now() - startedAt);
        expect(result).toHaveLength(50);
      }
      expect(p95(samples)).toBeLessThan(150);
    });
  });

  it('keeps 20k-mailbox warm reads scale-invariant with foreign records', async () => {
    await runWithWorkspace(`mailbox-index-perf-${process.pid}`, async () => {
      await seedInBatches(20_000, async (index) => {
        const target = index < 100;
        const personaId = target ? 'persona_target' : `persona_foreign_${index % 9}`;
        const id = `mailbox_${String(index).padStart(5, '0')}`;
        await saveCollectionItem(
          ENDURING_AGENT_COLLECTIONS.mailboxItems,
          id,
          PersonaMailboxItemSchema.parse({
            schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
            id,
            personaId,
            idempotencyKey: index.toString(16).padStart(64, '0'),
            sequence: target ? index + 1 : Math.floor(index / 9) + 1,
            kind: 'assignment',
            priority: 'normal',
            status: 'queued',
            source: { kind: 'assignment', sourceId: `source-${id}` },
            createdAt: 1,
            updatedAt: index + 1,
          }),
        );
      });
      await getMailboxIndex();
      await listPersonaMailboxItems('persona_target', { limit: 50 });

      const samples: number[] = [];
      for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
        const startedAt = performance.now();
        const result = await listPersonaMailboxItems('persona_target', { limit: 50 });
        samples.push(performance.now() - startedAt);
        expect(result).toHaveLength(50);
        expect(result.every(item => item.personaId === 'persona_target')).toBe(true);
      }

      // Foreign cardinality is 199x the returned target set, but warm reads still
      // open only the requested target records. Timing is secondary evidence.
      expect(p95(samples)).toBeLessThan(150);
    });
  });
});
