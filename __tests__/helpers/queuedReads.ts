import { waitUntil } from './waitFor';

/** Reads waiting for a free slot, as the admission keeps them. */
export const queuedReads = () => (globalThis as { __flujoConversationLogReadAdmission?: { waiters?: unknown[] } }).__flujoConversationLogReadAdmission?.waiters?.length ?? 0;

/** Settles when `read` waits for a free slot, or (wrongly) finished without one. */
export const queuedOrDone = (read: Promise<unknown>) =>
  Promise.race([read, waitUntil(() => queuedReads() === 1, { waitingFor: 'the read to queue' })]);
