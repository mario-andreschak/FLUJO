import { NextRequest, NextResponse } from 'next/server';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { roleAdminErrorResponse } from '@/app/v1/roles/_response';
import { duplicatePublicRole } from '@/backend/services/enduringAgents';
import { EnduringAgentIdSchema } from '@/shared/types/enduringAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/roles/[roleId]/duplicate/route');
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ roleId: string }> };

async function POST_handler(request: NextRequest, { params }: RouteContext) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const { roleId } = await params;
  if (!EnduringAgentIdSchema.safeParse(roleId).success) {
    return NextResponse.json({ error: 'Role not found.' }, { status: 404 });
  }
  const body = await readJsonBodyOr(request, null);
  try {
    return NextResponse.json(await duplicatePublicRole(roleId, body), { status: 201 });
  } catch (error) {
    const response = roleAdminErrorResponse(error); if (response) return response;
    log.error('Failed to duplicate Role', error);
    return brokeOff(error, 'Failed to duplicate Role.');
  }
}

export const POST = withWorkspaceRoute(POST_handler);
