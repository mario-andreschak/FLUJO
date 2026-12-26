import { workIsOver } from '@/backend/services/earlierFiles/filesOfCall';
import { releaseRunOwnedBashSessions } from '@/backend/services/mcp/ownerScope';
import { cancelHandedBackCalls } from './handlers/handedBackToolCalls';

/** Ends what a finished run left running: its "still running" tool calls, and its Bash sessions unless a harness owns them. */
export function releaseRunOwnedWork(ownerScope: string | undefined, conversationId: string, { bash }: { bash: boolean }): void {
  cancelHandedBackCalls(conversationId);
  void workIsOver(ownerScope);
  if (bash) void releaseRunOwnedBashSessions(ownerScope);
}
