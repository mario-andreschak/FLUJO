/**
 * User-facing conversation status helpers (issue #1760).
 *
 * The execution engine keeps `SharedState.status === 'error'` on cancellation
 * for API backward compatibility while durably recording
 * `recovery.classification === 'cancelled'` (and `isCancelled === true`).
 * Projection routes and UI surfaces share these helpers so a conversation or
 * helper stopped by the user or its workflow renders as "Stopped" rather than
 * "Error", while genuine failures still render as "Error".
 *
 * Pure and dependency-free so both backend routes and frontend UI can share it.
 */

export type DisplayConversationStatus =
  | 'running'
  | 'waiting'
  | 'awaiting_tool_approval'
  | 'paused_debug'
  | 'completed'
  | 'stopped'
  | 'error'
  | 'capped';

export interface ConversationStatusSource {
  status?: string | null;
  isCancelled?: boolean | null;
  recovery?: { classification?: string | null } | null;
}

/**
 * True when a conversation ended because it was stopped by the user, its
 * workflow, or an ancestor run — never for a genuine execution failure.
 */
export function isStoppedConversation(
  source: ConversationStatusSource | null | undefined,
): boolean {
  if (!source) return false;
  if (source.status === 'stopped') return true;
  if (source.status !== 'error') return false;
  return source.isCancelled === true || source.recovery?.classification === 'cancelled';
}

/**
 * Resolve a persisted/live conversation's user-facing status, projecting a
 * cancelled `error` state to `'stopped'` while preserving every other status.
 */
export function resolveDisplayConversationStatus(
  source: ConversationStatusSource | null | undefined,
): DisplayConversationStatus | undefined {
  if (!source?.status) return undefined;
  if (isStoppedConversation(source)) return 'stopped';
  switch (source.status) {
    case 'running':
    case 'waiting':
    case 'awaiting_tool_approval':
    case 'paused_debug':
    case 'completed':
    case 'stopped':
    case 'error':
    case 'capped':
      return source.status;
    default:
      return undefined;
  }
}
