import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readPersonaHistory } from '@/backend/services/enduringAgents/personaPage';
import { PERSONA_ACTIVITY_KINDS, PERSONA_PRESENTATION_OUTCOMES } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { partOfPersona, shownCount, type PersonaRoute } from '../_partOf';

export const dynamic = 'force-dynamic';

const Query = z.object({
  chats: shownCount,
  entries: shownCount,
  kind: z.enum(PERSONA_ACTIVITY_KINDS).optional(),
  outcome: z.enum(PERSONA_PRESENTATION_OUTCOMES).optional(),
  since: z.coerce.number().optional(),
});

async function GET_handler(request: NextRequest, route: PersonaRoute) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  return partOfPersona(request, route, Query, readPersonaHistory);
}

export const GET = withWorkspaceRoute(GET_handler);
