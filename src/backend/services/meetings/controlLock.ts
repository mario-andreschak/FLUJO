import { createHash } from 'crypto';

import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { workspaceCacheKey } from '@/utils/workspace';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

declare global {
  // Next development bundles can instantiate this module more than once. A
  // process-global promise chain complements the cross-process workspace lock.
  var __flujo_meeting_control_locks: Map<string, Promise<unknown>> | undefined;
}

const controlLocks = global.__flujo_meeting_control_locks
  ?? (global.__flujo_meeting_control_locks = new Map());

function meetingControlLockId(meetingId: string): string {
  const digest = createHash('sha256').update(meetingId).digest('hex').slice(0, 40);
  return `meeting_control_${digest}`;
}

/** Serialize all authoritative snapshot/event mutations for one meeting. */
export function withMeetingControlLock<T>(
  meetingId: string,
  task: () => Promise<T>,
): Promise<T> {
  return oneAfterTheOther(controlLocks, workspaceCacheKey('meeting-runtime', meetingId), () =>
    withWorkspaceRuntimeLock(meetingControlLockId(meetingId), async (lock) => {
      await lock.assertOwned();
      return task();
    }));
}
