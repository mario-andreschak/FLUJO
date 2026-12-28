import { NextRequest, NextResponse } from 'next/server';

import { brokeOff } from '@/app/api/_brokeOff';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import { duplicatePersona } from '@/backend/services/enduringAgents';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/personas/[personaId]/duplicate/route');
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ personaId: string }> };

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona was not found.' }, { status: 404 });
  }
  try {
    return NextResponse.json(await duplicatePersona(personaId, await readJsonBodyOr(request, null)), { status: 201 });
  } catch (error) {
    const response = personaDomainErrorResponse(error); if (response) return response;
    log.error(`Failed to duplicate Persona ${JSON.stringify(personaId)}`, error);
    return brokeOff(error, 'Failed to duplicate Persona.');
  }
}

export const POST = withWorkspaceRoute(POST_handler);
