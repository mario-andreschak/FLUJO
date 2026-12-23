import {
  insertSequenceRegistryKey,
  newSequenceRegistryAccounting,
  releaseSequenceRegistryKey,
  sequenceRegistryDiagnostics,
} from '@/backend/execution/flow/conversationSequenceRegistry';

it('admits every active owner without a fixed key or byte ceiling', () => {
  const sequences = new Map<string, number>();
  const accounting = newSequenceRegistryAccounting();
  for (let index = 0; index < 5000; index++) {
    insertSequenceRegistryKey(sequences, accounting, `workspace\0id-${index}`, index + 100);
  }
  expect(sequences.size).toBe(5000);
  expect(sequenceRegistryDiagnostics(sequences, accounting)).toMatchObject({
    keys: 5000,
    releasedKeys: 0,
  });
});

it('releases inactive owners and keeps accounting exact', () => {
  const sequences = new Map<string, number>();
  const accounting = newSequenceRegistryAccounting();
  insertSequenceRegistryKey(sequences, accounting, 'old', 10);
  insertSequenceRegistryKey(sequences, accounting, 'active', 20);
  const before = sequenceRegistryDiagnostics(sequences, accounting).keyBytes;

  expect(releaseSequenceRegistryKey(sequences, accounting, 'old')).toBe(true);
  expect(releaseSequenceRegistryKey(sequences, accounting, 'old')).toBe(false);
  expect(sequences).toEqual(new Map([['active', 20]]));
  expect(sequenceRegistryDiagnostics(sequences, accounting)).toMatchObject({
    keys: 1,
    releasedKeys: 1,
    keyBytes: expect.any(Number),
  });
  expect(sequenceRegistryDiagnostics(sequences, accounting).keyBytes).toBeLessThan(before);
});

it('updates an active owner without charging its key twice', () => {
  const sequences = new Map<string, number>();
  const accounting = newSequenceRegistryAccounting();
  insertSequenceRegistryKey(sequences, accounting, 'active', 10);
  const bytes = sequenceRegistryDiagnostics(sequences, accounting).keyBytes;
  insertSequenceRegistryKey(sequences, accounting, 'active', 11);
  expect(sequenceRegistryDiagnostics(sequences, accounting)).toMatchObject({
    keys: 1,
    keyBytes: bytes,
  });
  expect(sequences.get('active')).toBe(11);
});

it('reconciles test-store migration without retaining a second per-key metadata map', () => {
  const sequences = new Map<string, number>();
  const accounting = newSequenceRegistryAccounting();
  insertSequenceRegistryKey(sequences, accounting, 'old', 10);
  sequences.clear();
  expect(sequenceRegistryDiagnostics(sequences, accounting)).toMatchObject({ keys: 0, keyBytes: 0 });
  insertSequenceRegistryKey(sequences, accounting, 'replacement', 0);
  expect(sequenceRegistryDiagnostics(sequences, accounting)).toMatchObject({ keys: 1 });
  expect(Object.keys(accounting).sort()).toEqual(['accountedCount', 'keyBytes', 'releasedKeys']);
});
