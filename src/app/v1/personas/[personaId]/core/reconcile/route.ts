import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import { reconcilePersonaCore } from '@/backend/services/enduringAgents/personaCorePreparation';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/[personaId]/core/reconcile/route');
export const dynamic = 'force-dynamic';

const InputSchema = z.object({
  expectedCoreFlowRef: z.string().trim().min(1).max(256).optional(),
  expectedActiveRevisionId: EnduringAgentIdSchema.optional(),
  enableGoalAbilities: z.object({
    expectedFlowUpdatedAt: z.number().int().nonnegative().optional(),
    processNodeId: z.string().trim().min(1).max(256),
  }).strict().optional(),
}).strict();

async function POST_handler(
  request: NextRequest,
  { params }: { params: Promise<{ personaId: string }> },
) {
  const notLoopback = assertLocalRequest(request, { strictLoopback: true });
  if (notLoopback) return notLoopback;
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  }
  const parsed = InputSchema.safeParse(await readJsonBodyOr(request, null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid Core reconciliation request.' }, { status: 400 });
  try {
    return NextResponse.json(await reconcilePersonaCore({ personaId, enableGoalAbilities: parsed.data.enableGoalAbilities }));
  } catch (error) {
    const response = personaDomainErrorResponse(error);
    if (response) return response;
    log.error('Failed to reconcile Persona Core', error);
    return brokeOff(error, 'Failed to reconcile Persona Core.');
  }
}

export const POST = withWorkspaceRoute(POST_handler);
