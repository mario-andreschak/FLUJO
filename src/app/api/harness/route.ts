import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { harnessRunView, listHarnessRuns, startHarnessRun } from '@/backend/services/harness/service';
import { harnessModelOptions } from '@/backend/services/harness/model';
import { harnessBody, harnessErrorResponse } from './_helpers';

export const runtime = 'nodejs';

export const GET = withWorkspaceRoute(async (request: Request) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const query = new URL(request.url).searchParams;
    const [page, models] = await Promise.all([
      listHarnessRuns({ cursor: query.get('cursor') ?? undefined, profileId: query.get('profileId') ?? undefined }), harnessModelOptions(),
    ]);
    return Response.json({ models, ...page }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return harnessErrorResponse(error); }
});

export const POST = withWorkspaceRoute(async (request: Request) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try { return Response.json(harnessRunView(await startHarnessRun(await harnessBody(request))), { status: 201 }); }
  catch (error) { return harnessErrorResponse(error); }
});
