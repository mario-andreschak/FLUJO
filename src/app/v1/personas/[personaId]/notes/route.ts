import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readPersonaNotes } from '@/backend/services/enduringAgents/personaNotes';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { partOfPersona, shownCount, type PersonaRoute } from '../_partOf';

export const dynamic = 'force-dynamic';

const Query = z.object({
  q: z.string().optional(),
  note: z.string().optional(),
  look: shownCount,
  important: shownCount,
  remembered: shownCount,
  forgotten: shownCount,
});

async function GET_handler(request: NextRequest, route: PersonaRoute) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  return partOfPersona(request, route, Query, (personaId, { q, note, ...show }) => (
    readPersonaNotes(personaId, { query: q, open: note, show })
  ));
}

export const GET = withWorkspaceRoute(GET_handler);
