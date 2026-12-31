import { promises as fs } from 'fs';
import { cpus, release } from 'os';
import path from 'path';
import { performance } from 'perf_hooks';

import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { getMemoryIndex } from '@/backend/services/enduringAgents/indexing';
import { searchPersonaMemory } from '@/backend/services/enduringAgents/memoryKernel';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { ENDURING_AGENT_SCHEMA_VERSION, MemoryItemSchema } from '@/shared/types/enduringAgent';
import { saveShardedCollectionItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';

import { summarizeLatency } from './benchmarks/recallMetrics';
import { createPersonaFromRole } from './fixtures/personaFactory';

const describePerf = process.env.FLUJO_PERF_TESTS === '1' ? describe : describe.skip;
const NOTES = 50_000;
const SAMPLES = 20;
const FIXTURE_VERSION = 'persona-memory-recall-v2';

const memoryId = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;

describePerf('memory recall with 50k notes (opt-in)', () => {
  jest.setTimeout(600_000);

  it('finds a note in other forms of its words below 150ms p95', async () => {
    await runWithWorkspace(`memory-perf-${process.pid}`, async () => {
      const { persona } = await createPersonaFromRole({ name: 'Recall Benchmark', idempotencyKey: FIXTURE_VERSION });
      for (let start = 0; start < NOTES; start += 250) {
        // One bulk mutation per batch: nested writes share its admission.
        await withWorkspaceMutation(() => Promise.all(Array.from({ length: Math.min(250, NOTES - start) }, async (_, offset) => {
          const index = start + offset;
          const id = memoryId(index);
          await saveShardedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, persona.id, id, MemoryItemSchema.parse({
            schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
            id,
            personaId: persona.id,
            kind: 'semantic',
            scope: 'persona',
            status: 'active',
            content: index === NOTES - 1 ? 'Deploys run from the release branch.' : `Synthetic memory item ${index}`,
            confidence: 0.8,
            importance: 0.5,
            sourceRefs: [{ kind: 'user_statement', id: `source-${index}` }],
            trust: 'verified_tool',
            createdAt: 1,
            updatedAt: index + 1,
          }));
        })));
      }
      // The notes were written past the index, so it is built anew from them.
      await fs.rm(path.join(getWorkspaceDataDir(), 'db', 'indexes', 'persona-memories'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      expect((await getMemoryIndex(persona.id)).entries).toHaveLength(NOTES);

      const ask = () => searchPersonaMemory(persona.id, { query: 'What do we deploy when releasing?', asOf: NOTES + 1, limit: 10 });
      const first = await ask();
      expect(first.map(({ item }) => item.id)).toEqual([memoryId(NOTES - 1)]);

      const samples: number[] = [];
      for (let sample = 0; sample < SAMPLES; sample += 1) {
        const startedAt = performance.now();
        const found = await ask();
        samples.push(performance.now() - startedAt);
        expect(found).toEqual(first);
      }

      const latencyMilliseconds = summarizeLatency(samples);
      const report = {
        fixture: { version: FIXTURE_VERSION, itemCount: NOTES },
        commit: process.env.FLUJO_BENCHMARK_COMMIT ?? 'unreported',
        runtime: { node: process.version, platform: process.platform, osRelease: release(), cpuModel: cpus()[0]?.model, cpus: cpus().length },
        latencyMilliseconds,
      };
      process.stdout.write(`${JSON.stringify(report)}\n`);
      const output = process.env.FLUJO_MEMORY_BENCHMARK_OUTPUT;
      if (output) {
        await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
        await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
      }
      expect(latencyMilliseconds.p95).toBeLessThan(150);
    });
  });
});
