import type { PersonaAttribution } from '@/shared/types/enduringAgent';
import type { FlowExecutionAuthority } from './types';
import { isStorageError } from '@/utils/durableSave';
import { inheritNativeOriginalAuthority } from './nativeOriginalAuthorityInheritance';
import { assertExecutionExtensionCurrent, commitExecutionExtensionMutation,
  executionExtensionSharesPersonaAuthority, type ExecutionExtensionContext } from '@/backend/execution/extensions';

/**
 * A tagged run-level failure used at durable Flow mutation boundaries.
 *
 * Resource capture is intentionally best-effort for ordinary runs.  A lost
 * Persona/meeting fence is different: callers must not turn it into a harmless
 * capture warning and let a stale worker continue.  Tagging authority failures
 * lets those broad compatibility catches preserve their legacy behaviour while
 * still failing the authoritative run closed.
 */
export class FlowExecutionAuthorityError extends Error {
  readonly code = 'flow_execution_authority_lost';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'FlowExecutionAuthorityError';
  }
}

export interface FlowDurableMutationContext {
  executionExtensionContext?: ExecutionExtensionContext;
  executionAuthority?: FlowExecutionAuthority;
  personaAttribution?: PersonaAttribution;
}

/** Causal children inherit fencing and audit attribution, never Persona abilities. */
const authorityForwardingRoot = globalThis as typeof globalThis & {
  __flujoFlowAuthorityParents?: WeakMap<FlowExecutionAuthority, FlowExecutionAuthority>;
};
const forwardingAuthorityParents = authorityForwardingRoot.__flujoFlowAuthorityParents ??= new WeakMap<FlowExecutionAuthority, FlowExecutionAuthority>();

/** Only wrappers constructed here prove exact assertion forwarding. */
export function flowAssertionRoot(authority: FlowExecutionAuthority): FlowExecutionAuthority {
  let current = authority;
  const seen = new Set<FlowExecutionAuthority>();
  while (forwardingAuthorityParents.has(current)) {
    if (seen.has(current) || seen.size >= 256) throw new FlowExecutionAuthorityError('Invalid authority forwarding chain.');
    seen.add(current);
    current = forwardingAuthorityParents.get(current)!;
  }
  return current;
}

export function subflowExecutionAuthority(authority?: FlowExecutionAuthority): FlowExecutionAuthority | undefined {
  if (!authority) return undefined;
  const child = {
    signal: authority.signal,
    assertCurrent: () => authority.assertCurrent(),
    ...(authority.commitWhileCurrent ? { commitWhileCurrent: authority.commitWhileCurrent.bind(authority) } : {}),
  };
  inheritNativeOriginalAuthority(authority, child);
  const frozen = Object.freeze(child);
  forwardingAuthorityParents.set(frozen, authority);
  return frozen;
}

/** The state works under this authority from now on. It is never saved with it. */
export function lendExecutionAuthority(state: FlowDurableMutationContext, authority: FlowExecutionAuthority | undefined): void {
  if (authority) Object.defineProperty(state, 'executionAuthority', { value: authority, enumerable: false, configurable: true, writable: true });
}

/**
 * What a person does in chats of an agent with memory while its work there stands still is saved under this right. The
 * caller holds the lock of the chat, so that work cannot go on meanwhile.
 */
export async function withRightAtRest<Result>(chats: readonly FlowDurableMutationContext[], change: () => Promise<Result>): Promise<Result> {
  const right: FlowExecutionAuthority = {
    signal: new AbortController().signal, assertCurrent: async () => undefined, commitWhileCurrent: (task) => task(),
  };
  for (const chat of chats) lendExecutionAuthority(chat, right);
  try {
    return await change();
  } finally {
    for (const chat of chats) if (chat.executionAuthority === right) delete chat.executionAuthority;
  }
}

export function isFlowExecutionAuthorityError(
  error: unknown,
): error is FlowExecutionAuthorityError {
  return error instanceof FlowExecutionAuthorityError
    || (
      Boolean(error)
      && typeof error === 'object'
      && (error as { code?: unknown }).code === 'flow_execution_authority_lost'
    );
}

export function rethrowFlowExecutionAuthorityError(error: unknown): void {
  if (isFlowExecutionAuthorityError(error)) throw error;
}

function missingAuthorityError(): FlowExecutionAuthorityError {
  return new FlowExecutionAuthorityError(
    'Persona-attributed durable Flow mutation requires current execution authority.',
  );
}

/** Re-check a lease/generation immediately after a long provider/tool call. */
export async function assertFlowExecutionCurrent(
  context: FlowDurableMutationContext,
): Promise<void> {
  const { executionAuthority, personaAttribution } = context;
  if (context.executionExtensionContext) {
    try { await assertExecutionExtensionCurrent(context.executionExtensionContext); }
    catch { throw new FlowExecutionAuthorityError('Private execution authority was lost.'); }
    if (executionExtensionSharesPersonaAuthority(context.executionExtensionContext, executionAuthority)) return;
  }
  if (personaAttribution && !executionAuthority) throw missingAuthorityError();
  if (!executionAuthority) return;
  try {
    await executionAuthority.assertCurrent();
  } catch (cause) {
    if (isFlowExecutionAuthorityError(cause)) throw cause;
    throw new FlowExecutionAuthorityError('Flow execution authority was lost.', { cause });
  }
}

/**
 * Commit a durable resource/lineage/event projection only while the owning
 * Persona lease or meeting generation is current.
 *
 * Production Persona and meeting authorities expose commitWhileCurrent, which
 * holds their cross-process lock for the complete mutation.  The assertion-only
 * fallback preserves older non-Persona integrations; Persona attribution fails
 * closed when the lock-capable authority is absent.
 */
export async function commitFlowDurableMutation<T>(
  context: FlowDurableMutationContext,
  task: () => Promise<T>,
): Promise<T> {
  if (context.executionExtensionContext) {
    if (executionExtensionSharesPersonaAuthority(context.executionExtensionContext, context.executionAuthority)) {
      return commitExecutionExtensionMutation(context.executionExtensionContext, task);
    }
    return commitExecutionExtensionMutation(context.executionExtensionContext, () => commitFlowDurableMutation(
      { ...context, executionExtensionContext: undefined }, task));
  }
  const { executionAuthority, personaAttribution } = context;
  if (personaAttribution && !executionAuthority?.commitWhileCurrent) {
    throw missingAuthorityError();
  }
  if (!executionAuthority) return task();

  if (!executionAuthority.commitWhileCurrent) {
    await assertFlowExecutionCurrent(context);
    const result = await task();
    await assertFlowExecutionCurrent(context);
    return result;
  }

  let taskFailure: unknown;
  let taskFailed = false;
  try {
    return await executionAuthority.commitWhileCurrent(async () => {
      try {
        return await task();
      } catch (error) {
        taskFailed = true;
        taskFailure = error;
        throw error;
      }
    });
  } catch (cause) {
    // Preserve store/provider errors produced by the task itself.  Only failures
    // from acquiring/validating/releasing the authority become run-level fence
    // errors that best-effort capture catches must rethrow.
    if (taskFailed && cause === taskFailure) throw cause;
    // A disk that took no lock file says nothing about the right to work: what was to be saved waits for it.
    if (isFlowExecutionAuthorityError(cause) || isStorageError(cause)) throw cause;
    throw new FlowExecutionAuthorityError('Flow durable mutation lost execution authority.', { cause });
  }
}
