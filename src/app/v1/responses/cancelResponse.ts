import { NextResponse } from 'next/server';
import { stopWaitingRun } from '@/app/v1/agentRuns/waitingRuns';
import { cancelClientToolTurn } from '@/backend/services/model/clientTools/clientToolTurns';
import { createLogger } from '@/utils/logger';
import { fleetAgentCaller } from './fleetAgent';
import { responsesCorsHeaders } from './responsesService';
import { claimWaitingResponse, forgetWaitingResponse, stopNumber } from './waitingResponses';

const log = createLogger('app/v1/responses/cancelResponse');

/**
 * `POST /v1/responses/{id}/cancel` (#1954): the caller gives up on a response that waits for it (its tool results,
 * or for a Fleet run here the person's approval). The run behind it stops here, and the conversation keeps what it
 * did. Only the caller that may continue the response may cancel it; anyone else is told it does not exist. A linked
 * machine can stop a request that is still on its way or being made ready: no run goes on with it then.
 */
export async function cancelWaitingResponse(request: Request, responseId: string): Promise<Response> {
  const peerId = await fleetAgentCaller(request, true);
  if (peerId) stopNumber(responseId);
  const waiting = await claimWaitingResponse(responseId, { peerId });
  if (!waiting) {
    return NextResponse.json({
      error: { message: 'FLUJO keeps no response with this id that waits: it ended, was cancelled, or waited too long.', type: 'invalid_request_error', code: 'response_not_found', param: 'response_id' },
    }, { status: 404, headers: responsesCorsHeaders });
  }
  await forgetWaitingResponse(waiting.id);
  const releasedTurn = waiting.callIds.length ? await cancelClientToolTurn(waiting.callIds) : false;
  const conversationId = waiting.fleet?.conversationId ?? waiting.conversationId;
  const stoppedRun = conversationId ? await stopWaitingRun(conversationId) : false;
  log.info('Cancelled a response that waited for its caller', { releasedTurn, stoppedRun, fleet: Boolean(waiting.fleet) });
  return NextResponse.json({ id: waiting.id, object: 'response', model: waiting.model, status: 'cancelled', output: [] }, { headers: responsesCorsHeaders });
}
