import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { readPersonaPage } from '@/backend/services/enduringAgents/personaPage';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { partOfPersona, shownCount, type PersonaRoute } from '../_partOf';

export const dynamic = 'force-dynamic';

const Query = z.object({ endedTasks: shownCount, task: z.string().optional() });

async function GET_handler(request: NextRequest, route: PersonaRoute) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const viewer = await matterViewer(request);
  return partOfPersona(request, route, Query, (personaId, query) => readPersonaPage(personaId, query, viewer));
}

export const GET = withWorkspaceRoute(GET_handler);
