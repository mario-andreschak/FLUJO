import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import { getPersona, getPersonaWorkItem, restorePersonaVersion, restoreTaskVersion } from '@/backend/services/enduringAgents';
import { listVersions } from '@/backend/services/enduringAgents/personaVersions';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/personas/[personaId]/versions/route');
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ personaId: string }> };

const QuerySchema = z.object({
  taskId: EnduringAgentIdSchema.optional(),
  before: z.coerce.number().int().nonnegative().optional(),
}).strict();
const RestoreSchema = z.object({ versionId: z.string().min(1).max(40), taskId: EnduringAgentIdSchema.optional() }).strict();

const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404 });

async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  const { workspace: _workspace, ...asked } = Object.fromEntries(request.nextUrl.searchParams);
  const query = QuerySchema.safeParse(asked);
  if (!query.success) return NextResponse.json({ error: 'Invalid query.' }, { status: 400 });
  const { taskId, before } = query.data;
  try {
    if (!EnduringAgentIdSchema.safeParse(personaId).success || !await getPersona(personaId)) return notFound();
    if (taskId && !await getPersonaWorkItem(personaId, taskId)) return notFound();
    return NextResponse.json(await listVersions(taskId ? 'persona-task' : 'persona', taskId ?? personaId, before));
  } catch (error) {
    log.error('Failed to read earlier versions', error);
    return NextResponse.json({ error: 'Failed to read earlier versions.' }, { status: 500 });
  }
}

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) return notFound();
  try {
    const { versionId, taskId } = RestoreSchema.parse(await readJsonBodyOr(request, null));
    return NextResponse.json(taskId
      ? await restoreTaskVersion(personaId, taskId, versionId)
      : await restorePersonaVersion(personaId, versionId));
  } catch (error) {
    const response = personaDomainErrorResponse(error);
    if (response) return response;
    log.error('Failed to bring back an earlier version', error);
    return NextResponse.json({ error: 'Failed to bring back this version.' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
