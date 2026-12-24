import notePairsJson from '../fixtures/memory-ranking/note-pairs-v1.json';
import {
  memoryNotePairsDataset,
  runMemoryExperiment,
} from '@/backend/services/enduringAgents/memoryExperimentHarness';
import type { MemoryNotePairs } from '@/backend/services/enduringAgents/memoryExperimentTypes';
import { CURRENT_MEMORY_VARIANT } from '@/backend/services/enduringAgents/memoryRanking';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';

const pairs = notePairsJson as unknown as MemoryNotePairs;
const dataset = memoryNotePairsDataset(pairs);

describe('labelled pairs of a confirmed note and a new one (issue #2032)', () => {
  const [{ duplicateOutcomes }] = runMemoryExperiment(dataset, [CURRENT_MEMORY_VARIANT]);
  const texts = (ids: readonly { caseId: string }[]) => ids.map(({ caseId }) => {
    const index = dataset.duplicates.findIndex(({ id }) => id === caseId);
    return `${caseId}: ${dataset.items[index].content} | ${dataset.duplicates[index].incoming.content}`;
  });

  it('covers every language FLUJO offers with at least 200 pairs', () => {
    expect(Object.keys(pairs.languages).sort()).toEqual(SUPPORTED_LOCALES.map(({ code }) => code).sort());
    expect(duplicateOutcomes.length).toBeGreaterThanOrEqual(200);
  });

  it('keeps every note apart that says something else', () => {
    expect(texts(duplicateOutcomes.filter(({ expectedDuplicate, predictedDuplicate }) => (
      !expectedDuplicate && predictedDuplicate
    )))).toEqual([]);
  });

  it('joins every note that is only typed differently', () => {
    expect(texts(duplicateOutcomes.filter(({ correct, mayWait }) => !correct && !mayWait))).toEqual([]);
  });
});
