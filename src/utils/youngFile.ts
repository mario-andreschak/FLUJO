import type { BigIntStats } from 'node:fs';

/** The times of files move in steps of up to 16 ms. */
const TOO_YOUNG_MS = 50;

/** A file that changed while it was looked at, or shortly before, may have changed again without its times telling. */
export function isTooYoungToTell({ ctimeNs }: Pick<BigIntStats, 'ctimeNs'>, lookedFrom: number, lookedUntil = lookedFrom): boolean {
  const changed = Number(ctimeNs / BigInt(1_000_000));
  return changed >= lookedFrom - TOO_YOUNG_MS && changed <= lookedUntil + TOO_YOUNG_MS;
}
