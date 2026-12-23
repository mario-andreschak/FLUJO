const ENTRY_ALLOWANCE = 96;

export interface SequenceRegistryAccounting {
  keyBytes: number;
  accountedCount: number;
  releasedKeys: number;
}

export function newSequenceRegistryAccounting(): SequenceRegistryAccounting {
  return { keyBytes: 0, accountedCount: 0, releasedKeys: 0 };
}

function keyBytes(key: string): number {
  return key.length * 2 + ENTRY_ALLOWANCE;
}

function reconcile(sequences: Map<string, number>, accounting: SequenceRegistryAccounting): void {
  if (accounting.accountedCount === sequences.size) return;
  let bytes = 0;
  for (const key of sequences.keys()) bytes += keyBytes(key);
  accounting.keyBytes = bytes;
  accounting.accountedCount = sequences.size;
}

export function insertSequenceRegistryKey(
  sequences: Map<string, number>,
  accounting: SequenceRegistryAccounting,
  key: string,
  value: number,
): void {
  reconcile(sequences, accounting);
  if (!sequences.has(key)) {
    accounting.keyBytes += keyBytes(key);
    accounting.accountedCount++;
  }
  sequences.set(key, value);
}

export function releaseSequenceRegistryKey(
  sequences: Map<string, number>,
  accounting: SequenceRegistryAccounting,
  key: string,
): boolean {
  reconcile(sequences, accounting);
  if (!sequences.delete(key)) return false;
  accounting.keyBytes -= keyBytes(key);
  accounting.accountedCount--;
  accounting.releasedKeys++;
  return true;
}

export function sequenceRegistryDiagnostics(
  sequences: Map<string, number>,
  accounting: SequenceRegistryAccounting,
) {
  reconcile(sequences, accounting);
  return {
    keys: sequences.size,
    keyBytes: accounting.keyBytes,
    releasedKeys: accounting.releasedKeys,
  };
}
