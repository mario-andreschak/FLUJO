import { z } from 'zod';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { listHarnessExamples } from '@/backend/services/harness/examples';
import { harnessErrorResponse } from '../_helpers';

export const runtime = 'nodejs';
const Query = z.union([
  z.object({ flowId: z.string().min(1), cursor: z.string().optional() }).strict().transform(({ cursor, flowId }) => ({ cursor, owner: { kind: 'flow' as const, flowId } })),
  z.object({ personaId: z.string().min(1), behaviorId: z.string().min(1), cursor: z.string().optional() }).strict()
    .transform(({ cursor, ...owner }) => ({ cursor, owner: { kind: 'persona' as const, ...owner } })),
]);

export const GET = withWorkspaceRoute(async (request: Request) => {
  const locked = await assertUnlocked();
  if (locked) return locked;
  try {
    const { owner, cursor } = Query.parse(Object.fromEntries(new URL(request.url).searchParams));
    return Response.json(await listHarnessExamples(owner, cursor), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return harnessErrorResponse(error); }
});
