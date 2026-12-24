import { AsyncLocalStorage } from 'node:async_hooks';
import { getHeapStatistics } from 'node:v8';

export class ConversationLogReadPressureError extends Error {
  constructor(readonly code: 'CONVERSATION_LOG_READ_BUSY' | 'CONVERSATION_LOG_READ_MEMORY', readonly status: 429 | 503) {
    super(status === 429 ? 'Conversation history reads are busy. Retry shortly.' : 'Insufficient memory to safely load complete conversation history. Retry after active work finishes.');
    this.name = 'ConversationLogReadPressureError';
  }
}
type Slot = { open: boolean; nested: Set<Promise<unknown>> };
const runtime = globalThis as typeof globalThis & { __flujoConversationLogReadAdmission?: {
  active: number; bytes: number; waiters?: Array<() => void>; slots?: AsyncLocalStorage<Slot> } };
const admission = runtime.__flujoConversationLogReadAdmission ??= { active: 0, bytes: 0 };
const waiters = admission.waiters ??= [];
const slots = admission.slots ??= new AsyncLocalStorage();
export const CONVERSATION_LOG_READ_CONCURRENCY = 4;
/** A read waits this long for a slot or memory before it is refused. */
export const CONVERSATION_LOG_READ_WAIT_MS = 30_000;
/** UTF-16 text (2x) plus parsed objects and projection; measured well below this. */
const RESERVATION_FACTOR = 6;

function reservationBytes(size: number): number {
  const bytes = size * RESERVATION_FACTOR + 128 * 1024;
  if (!Number.isSafeInteger(bytes) || size < 0) throw new ConversationLogReadPressureError('CONVERSATION_LOG_READ_MEMORY', 503);
  return bytes;
}
function fits(bytes: number): boolean {
  const heap = getHeapStatistics();
  return admission.bytes + bytes <= heap.heap_size_limit - heap.used_heap_size - 64 * 1024 * 1024;
}
function wake(): void { for (const resolve of waiters.splice(0)) resolve(); }

/** Wait (FIFO wake-ups, bounded) for a root slot and heap headroom. A read that
 * runs alone always goes ahead: no other read could make more room for it. */
async function admitRoot(bytes: number): Promise<void> {
  const deadline = Date.now() + CONVERSATION_LOG_READ_WAIT_MS;
  for (;;) {
    const slot = admission.active < CONVERSATION_LOG_READ_CONCURRENCY;
    if (slot && (admission.active === 0 || fits(bytes))) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw slot ? new ConversationLogReadPressureError('CONVERSATION_LOG_READ_MEMORY', 503)
        : new ConversationLogReadPressureError('CONVERSATION_LOG_READ_BUSY', 429);
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, Math.min(remaining, 1000));
      waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }
}

/** Conservative UTF-16, parsed object, array and projection reservation; not a measured heap guarantee.
 * A read that starts within another one shares its slot and never waits: the slot it would wait for
 * could be the one it holds. It adds its own byte reservation.
 * Root release waits for all nested work, even if its callback returns or throws early.
 */
export async function withConversationLogReadAdmission<T>(size: number, task: () => Promise<T>): Promise<T> {
  const bytes = reservationBytes(size);
  const held = slots.getStore();
  if (held?.open) {
    admission.bytes += bytes;
    const nested = Promise.resolve().then(task).finally(() => { admission.bytes -= bytes; wake(); });
    held.nested.add(nested);
    void nested.then(() => held.nested.delete(nested), () => held.nested.delete(nested));
    return nested;
  }
  await admitRoot(bytes);
  const slot: Slot = { open: true, nested: new Set() };
  admission.active++; admission.bytes += bytes;
  try { return await slots.run(slot, task); }
  finally {
    slot.open = false;
    await Promise.allSettled([...slot.nested]);
    admission.active--; admission.bytes -= bytes;
    wake();
  }
}

export function getConversationLogReadAdmission() { return { active: admission.active, bytes: admission.bytes }; }
