import type { HarnessErrorCode } from '@/shared/types/harness';
import { isEncryptionLocked } from '@/utils/encryption/secure';

/** `code` lets the page say it in the person's language; `message` is for tools and scripts. */
export class HarnessError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code?: HarnessErrorCode) { super(message); }
}

export async function assertHarnessEnabled() {
  if (await isEncryptionLocked()) throw new HarnessError('FLUJO is locked. Unlock it, then go on.', 423, 'locked');
}
