import { withWorkspaceRoute } from '@/app/api/_workspace';
import { doesWorkWaitForMemory } from '@/backend/execution/flow/runAdmission';
import { didPeopleSignInBefore } from '@/backend/services/accounts/earlierSignIn';
import { isTurnTraceNotWritten } from '@/backend/execution/flow/turnTrace';
import { lostWithContainer } from '@/backend/services/workspace/lostWithContainer';
import type { StorageStatus } from '@/shared/types/waitingSave';
import { waitingSaves } from '@/utils/durableSave';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest, mayBeAtUnknownComputer } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

/** What FLUJO could not store yet, and why, whether new work waits for memory, what is missing in Docker, and whether to ask about sign-in. */
async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked({ toRead: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const status: StorageStatus = {
    waiting: waitingSaves(), traceNotWritten: isTurnTraceNotWritten(), workWaitsForMemory: doesWorkWaitForMemory(),
    lostWithContainer: await lostWithContainer(),
    isComputerUnknown: mayBeAtUnknownComputer(request) && assertLocalRequest(request, { strictLoopback: true, ownerGate: true }) !== null,
    didPeopleSignInBefore: await didPeopleSignInBefore().catch(() => false),
  };
  return Response.json(status, { headers: { 'Cache-Control': 'no-store' } });
}

export const GET = withWorkspaceRoute(GET_handler);
