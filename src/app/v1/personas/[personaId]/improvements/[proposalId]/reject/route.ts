import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaImprovementErrorResponse } from '@/app/v1/personas/_improvementResponse';
import {
  getBehaviorProposal,
  rejectBehaviorProposal,
  reopenBehaviorProposal,
} from '@/backend/services/enduringAgents';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/[personaId]/improvements/[proposalId]/reject/route');
export const dynamic = 'force-dynamic';
type RouteContext = { params: Promise<{ personaId: string; proposalId: string }> };

type Decide = typeof rejectBehaviorProposal;

async function decide(request: NextRequest, { params }: RouteContext, change: Decide, reason: string) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId, proposalId } = await params;
  if (
    !EnduringAgentIdSchema.safeParse(personaId).success
    || !EnduringAgentIdSchema.safeParse(proposalId).success
  ) {
    return NextResponse.json({ error: 'Improvement not found.' }, { status: 404 });
  }
  try {
    const proposal = await getBehaviorProposal(proposalId);
    if (!proposal || proposal.personaId !== personaId) {
      return NextResponse.json({ error: 'Improvement not found.' }, { status: 404 });
    }
    return NextResponse.json(await change(proposal.id, { actor: 'persona-owner', reason }));
  } catch (error) {
    const response = personaImprovementErrorResponse(error); if (response) return response;
    log.error('Failed to decide about a Persona improvement', error);
    return brokeOff(error, 'Could not save this decision about the improvement.');
  }
}

export const POST = withWorkspaceRoute((request: NextRequest, context: RouteContext) => (
  decide(request, context, rejectBehaviorProposal, 'Declined on the page of the agent.')
));
/** Undo for "No, thanks": the improvement waits for the person's word again. */
export const DELETE = withWorkspaceRoute((request: NextRequest, context: RouteContext) => (
  decide(request, context, reopenBehaviorProposal, 'Taken back on the page of the agent.')
));
