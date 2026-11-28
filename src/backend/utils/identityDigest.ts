import { createHash } from 'node:crypto';

/**
 * A short, stable name for a value that is already public or masked, used to
 * tell things apart: a sandbox container's name, the version stamp of an item
 * as the editor sees it. It is fast on purpose and never stores or checks a
 * secret; passwords and keys go through scrypt or the key-derivation helpers
 * in `src/utils/encryption`.
 */
export function identityDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
