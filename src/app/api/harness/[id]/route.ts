import { z } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import {
  cancelHarnessRun, continueHarnessRun, getHarnessRun, harnessExampleEvidence, harnessRunView, pauseHarnessRun, promoteHarnessRun, putHarnessRunInTrash,
} from '@/backend/services/harness/service';
import { harnessBody, harnessErrorResponse } from '../_helpers';
import { contentDisposition } from '@/shared/contentDisposition';

export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };
const ACTIONS = {
  pause: pauseHarnessRun, continue: continueHarnessRun, cancel: cancelHarnessRun, promote: (id: string) => promoteHarnessRun(id),
};

/** What the page shows; `example` gives one example with every answer, `download` everything. */
export const GET = withWorkspaceRoute(async (request: Request, context: Context) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const query = new URL(request.url).searchParams;
    const run = await getHarnessRun(z.uuid().parse((await context.params).id));
    const example = query.get('example');
    const download = query.has('download');
    return Response.json(download ? run : example === null ? harnessRunView(run) : harnessExampleEvidence(run, example), {
      headers: { 'Cache-Control': 'no-store',
        ...(download ? { 'Content-Disposition': contentDisposition('attachment', `${run.input.name}.json`) } : {}) } });
  } catch (error) { return harnessErrorResponse(error); }
});

export const POST = withWorkspaceRoute(async (request: Request, context: Context) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const id = z.uuid().parse((await context.params).id);
    const { action } = z.object({ action: z.enum(['pause', 'continue', 'cancel', 'promote']) }).strict().parse(await harnessBody(request));
    return Response.json(harnessRunView(await ACTIONS[action](id)));
  } catch (error) { return harnessErrorResponse(error); }
});

export const DELETE = withWorkspaceRoute(async (_request: Request, context: Context) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const entry = await putHarnessRunInTrash(z.uuid().parse((await context.params).id));
    return Response.json({ trashId: entry?.id });
  } catch (error) { return harnessErrorResponse(error); }
});
