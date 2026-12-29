import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { personaDomainErrorResponse } from '@/app/v1/personas/_domainResponse';
import {
  PersonaDeletionConflictError,
  PersonaDeletionNotFoundError,
  deletePersona,
  listPersonaFlowDispatches,
  listPersonaRuntimeRecordsStrict,
  movePersonaToTrash,
  pumpPersonaFlowDispatches,
  projectPersonaPresentation,
  readPersonaRuntimeSnapshot,
  updatePersonaSettings,
} from '@/backend/services/enduringAgents';
import { interruptedAmong, resultsOf } from '@/backend/services/enduringAgents/personaResults';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { onceItIsBack } from '@/backend/services/trash/comingBack';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { refusal, refusalOf } from '@/shared/refusal';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/[personaId]/route');
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ personaId: string }> };

/** @deprecated `GET /v1/personas/{personaId}/page` gives its state and tasks, `GET /v1/personas/{personaId}/notes` its notes, and `GET /v1/personas/{personaId}/history` its chats and what it did. */
async function GET_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  }
  try {
    const [snapshot, dispatches, records] = await Promise.all([
      readPersonaRuntimeSnapshot(personaId),
      listPersonaFlowDispatches(personaId),
      listPersonaRuntimeRecordsStrict(personaId),
    ]);
    const interruptedTaskIds = await interruptedAmong(personaId, snapshot?.bundle.workItems ?? [], dispatches);
    return snapshot
      ? NextResponse.json({
          ...snapshot.bundle,
          // Complete owner-scoped record projection. This read is not an atomic
          // quiescence certificate; guarded mutations recheck under the runtime lock.
          runtimeRecords: {
            complete: true,
            readConsistency: 'non_atomic',
            dispatches: dispatches.map((dispatch) => ({
              id: dispatch.id,
              state: dispatch.state,
              source: {
                kind: dispatch.admission.source.kind,
                sourceId: dispatch.admission.source.sourceId,
              },
              mailboxItemId: dispatch.mailboxItemId,
              activityId: dispatch.activityId ?? dispatch.outcome?.activityId,
              createdAt: dispatch.createdAt,
              updatedAt: dispatch.updatedAt,
            })),
            mailboxQueue: records.mailboxItems.map((item) => ({
              id: item.id,
              status: item.status,
              sequence: item.sequence,
              source: { kind: item.source.kind, sourceId: item.source.sourceId },
              claimedActivityId: item.claimedActivityId,
              targetActivityId: item.targetActivityId,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
            })),
            activities: records.activities.map((activity) => ({
              id: activity.id,
              status: activity.status,
              source: { kind: activity.source.kind, sourceId: activity.source.sourceId },
              leaseId: activity.leaseId,
              conversationId: activity.conversationId,
              runId: activity.runId,
              updatedAt: activity.updatedAt,
            })),
            lease: snapshot.bundle.lease ? {
              activityId: snapshot.bundle.lease.activityId,
              status: snapshot.bundle.lease.status,
              expiresAt: snapshot.bundle.lease.expiresAt,
            } : null,
          },
          runtime: snapshot.runtime,
          presentation: projectPersonaPresentation(snapshot.bundle, {
            activeActivityId: snapshot.runtime.projection.active?.activityId,
            ...resultsOf(dispatches),
            interruptedTaskIds,
          }),
        })
      : NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  } catch (error) {
    log.error(`Failed to read Persona ${JSON.stringify(personaId)}`, error);
    return brokeOff(error, 'Failed to read Persona.');
  }
}

async function PATCH_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  }
  const body = await readJsonBodyOr(request, null);
  await onceItIsBack('agent-with-memory', personaId);
  try {
    const persona = await updatePersonaSettings(personaId, body);
    if (persona.lifecycleState === 'idle') {
      void pumpPersonaFlowDispatches(persona.id).catch((error) => {
        log.error(`Failed to resume queued work for Persona ${JSON.stringify(persona.id)}`, error);
      });
    }
    return NextResponse.json(persona);
  } catch (error) {
    const response = personaDomainErrorResponse(error); if (response) return response;
    log.error(`Failed to update Persona ${JSON.stringify(personaId)}`, error);
    return brokeOff(error, 'Failed to update Persona.');
  }
}

/** Without a body the Persona goes to the trash; with a deletion preview's token it is erased for good. */
async function DELETE_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { personaId } = await params;
  if (!EnduringAgentIdSchema.safeParse(personaId).success) {
    return NextResponse.json({ error: 'Persona not found.' }, { status: 404 });
  }
  const body = await readJsonBodyOr(request, null);
  try {
    return NextResponse.json(body ? await deletePersona(personaId, body) : await movePersonaToTrash(personaId));
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Invalid Persona deletion confirmation.' }, { status: 400 });
    }
    if (error instanceof PersonaDeletionNotFoundError) {
      return NextResponse.json(refusalOf(error), { status: 404 });
    }
    if (error instanceof PersonaDeletionConflictError) {
      return NextResponse.json(refusal('agent-changed-since-preview', error.message), { status: 409 });
    }
    log.error(`Failed to delete Persona ${JSON.stringify(personaId)}`, error);
    return brokeOff(error, 'Failed to delete Persona.');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
