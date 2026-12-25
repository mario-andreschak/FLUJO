import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import { listNotesInUse } from '@/backend/services/enduringAgents';
import { findCopies } from '@/backend/services/enduringAgents/memoryCopies';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/personas/[personaId]/memories/copies/route');
export const dynamic = 'force-dynamic';
type RouteContext = { params: Promise<{ personaId: string }> };

/** Notes that say the same in other words. The first of each group says all that the others say. */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  }
  try {
    const groups = await findCopies(await listNotesInUse(personaId));
    return NextResponse.json({ groups: groups.map((notes) => notes.map(({ id }) => id)) });
  } catch (error) {
    const response = personaDomainErrorResponse(error); if (response) return response;
    log.error('Failed to look for notes that say the same', error);
    return NextResponse.json({ error: 'Failed to look for notes that say the same.' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
