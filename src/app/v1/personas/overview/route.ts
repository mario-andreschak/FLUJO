import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { readPersonaOverview } from '@/backend/services/enduringAgents/personaOverview';
import { DEFAULT_PERSONA_SUMMARY_PAGE_SIZE } from '@/backend/services/enduringAgents/personaSummary';
import { AGENT_GROUPS } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/overview/route');
export const dynamic = 'force-dynamic';

const Query = z.object({
  query: z.string().optional(),
  group: z.enum(AGENT_GROUPS).optional(),
  show: z.coerce.number().int().min(1).default(DEFAULT_PERSONA_SUMMARY_PAGE_SIZE),
});

/**
 * GET /v1/personas/overview?query=&group=&show=
 *
 * All Personas at one look: what each needs from the person, what it does now, what comes next by itself and what it
 * did last, who needs the person first. `counts` says how many of those with the words of `query` stand in each group.
 * `show` is how many are told of; ask for more of them with a higher number, as their order changes while they work.
 */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const query = Query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return NextResponse.json({ error: 'Invalid query.', issues: query.error.issues }, { status: 400 });
  try {
    return NextResponse.json(await readPersonaOverview(query.data, await matterViewer(request)));
  } catch (error) {
    log.error('Failed to read the overview of Personas', error);
    return brokeOff(error, 'Failed to read the overview of Personas.');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
