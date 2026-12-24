import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import { reopenMemoryConflict, resolveMemoryConflict } from '@/backend/services/enduringAgents';
import {
  EnduringAgentIdSchema,
  ReopenMemoryConflictInputSchema,
  ResolveMemoryConflictInputSchema,
} from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBodyOr } from '@/utils/http/jsonBody';

const log = createLogger(
  'app/v1/personas/[personaId]/memories/[memoryId]/resolve-conflict/route',
);
export const dynamic = 'force-dynamic';
type RouteContext = { params: Promise<{ personaId: string; memoryId: string }> };

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId, memoryId } = await params;
  if (
    !EnduringAgentIdSchema.safeParse(personaId).success
    || !EnduringAgentIdSchema.safeParse(memoryId).success
  ) {
    return NextResponse.json({ error: 'MemoryItem not found.' }, { status: 404 });
  }

  const body = await readJsonBodyOr(request, null);
  const parsed = ResolveMemoryConflictInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid conflict resolution request.', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(await resolveMemoryConflict(personaId, memoryId, parsed.data, { whileWorking: true }));
  } catch (error) {
    const response = personaDomainErrorResponse(error); if (response) return response;
    log.error('Failed to resolve Persona memory conflict', error);
    return NextResponse.json(
      { error: 'Failed to resolve Persona memory conflict.' },
      { status: 500 },
    );
  }
}

async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId, memoryId } = await params;
  const parsed = ReopenMemoryConflictInputSchema.safeParse(await readJsonBodyOr(request, null));
  if (
    !EnduringAgentIdSchema.safeParse(personaId).success
    || !EnduringAgentIdSchema.safeParse(memoryId).success
  ) {
    return NextResponse.json({ error: 'MemoryItem not found.' }, { status: 404 });
  }
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request to take back a decision.', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(await reopenMemoryConflict(personaId, memoryId, parsed.data.resolutionId, { whileWorking: true }));
  } catch (error) {
    const response = personaDomainErrorResponse(error); if (response) return response;
    log.error('Failed to take back a decision about Persona memory', error);
    return NextResponse.json({ error: 'Failed to take back this decision.' }, { status: 500 });
  }
}

export const POST = withWorkspaceRoute(POST_handler);
/** Undo for a decision: both notes count again as before, and the question is open again. */
export const DELETE = withWorkspaceRoute(DELETE_handler);
