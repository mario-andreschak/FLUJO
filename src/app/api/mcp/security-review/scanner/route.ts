import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { prepareSourceScanner, sourceScannerState } from '@/backend/services/mcp/securityReview/preparation';

export const runtime = 'nodejs';

const noStore = { headers: { 'Cache-Control': 'no-store' } };

/** Whether this machine can check the source of an app. */
async function GET_handler(request: Request) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  return Response.json(await sourceScannerState(), noStore);
}

/** Prepare the program that checks sources; GET reports the progress. */
async function POST_handler(request: Request) {
  const refused = assertLocalRequest(request) ?? await assertUnlocked();
  if (refused) return refused;
  return Response.json(await prepareSourceScanner(), noStore);
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
