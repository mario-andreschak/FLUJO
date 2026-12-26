import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readPersonaHistoryDetails } from '@/backend/services/enduringAgents/personaHistoryDetails';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/[personaId]/history/[key]/route');
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ personaId: string; key: string }> };

async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId, key } = await params;
  try {
    const details = EnduringAgentIdSchema.safeParse(personaId).success
      ? await readPersonaHistoryDetails(personaId, key) : null;
    return details
      ? NextResponse.json(details)
      : NextResponse.json({ error: 'Not found.' }, { status: 404 });
  } catch (error) {
    log.error('Failed to read the details of earlier work', error);
    return brokeOff(error, 'Failed to read the details.');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
