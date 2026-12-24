import contract from '@/shared/snapshotTransfer.json';

export const SNAPSHOT_ENCRYPTION = contract.snapshotEncryption;
export const SNAPSHOT_DEFAULT_LIMITS = contract.snapshotLimits;
/** The envelope for any size. A program asks for it; version 2 stays for those that rely on its limits. */
export const ANY_SIZE_VERSION = 3;
export type EnvelopeVersion = 2 | typeof ANY_SIZE_VERSION;

function configured(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value)) throw new Error('Snapshot limits are invalid.');
  return value;
}

/** No limits but those the operator of this machine set. */
export function getOperatorLimits() {
  return {
    maxFileBytes: configured('FLUJO_SNAPSHOT_MAX_FILE_BYTES', Infinity),
    maxUncompressedBytes: configured('FLUJO_SNAPSHOT_MAX_BYTES', Infinity),
    maxManifestBytes: Infinity, maxArchiveBytes: Infinity, maxEncryptedBytes: Infinity, maxMembers: Infinity,
  };
}

/** What a program that reads version 2 envelopes accepts. */
export function getSnapshotLimits() {
  const maxFileBytes = configured('FLUJO_SNAPSHOT_MAX_FILE_BYTES', SNAPSHOT_DEFAULT_LIMITS.maxFileBytes);
  const maxUncompressedBytes = configured('FLUJO_SNAPSHOT_MAX_BYTES', SNAPSHOT_DEFAULT_LIMITS.maxUncompressedBytes);
  const maxArchiveBytes = maxUncompressedBytes + SNAPSHOT_DEFAULT_LIMITS.maxManifestBytes;
  const maxEncryptedBytes = 4 * Math.ceil(maxArchiveBytes / 3) + 4096;
  if (!Number.isSafeInteger(maxArchiveBytes) || !Number.isSafeInteger(maxEncryptedBytes)) throw new Error('Snapshot limits are invalid.');
  return { ...SNAPSHOT_DEFAULT_LIMITS, maxFileBytes, maxUncompressedBytes, maxArchiveBytes, maxEncryptedBytes };
}
