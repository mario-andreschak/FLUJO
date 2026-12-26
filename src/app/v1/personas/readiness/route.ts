import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { getPersonaCreationReadiness, RoleVersionNotFoundError } from '@/backend/services/enduringAgents/factory';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/readiness');
export const dynamic = 'force-dynamic';

async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  try {
    return NextResponse.json(await getPersonaCreationReadiness(await readJsonBodyOr(request, null)));
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Invalid Persona configuration.' }, { status: 400 });
    }
    if (error instanceof RoleVersionNotFoundError) {
      return NextResponse.json(refusalOf(error), { status: 404 });
    }
    log.error('Failed to check Persona readiness', error);
    return brokeOff(error, 'Could not check Persona setup.');
  }
}

export const POST = withWorkspaceRoute(POST_handler);
