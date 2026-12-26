import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { endBringingIn } from '@/backend/services/otherChats';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** DELETE /api/chat-imports/{importId}: stops it when it is at work, and forgets it otherwise. The chats that came stay. */
async function DELETE_handler(request: NextRequest, { params }: { params: Promise<{ importId: string }> }) {
  const refused = await assertUnlocked() ?? assertLocalRequest(request);
  if (refused) return refused;
  await endBringingIn((await params).importId);
  return new NextResponse(null, { status: 204 });
}

export const DELETE = withWorkspaceRoute(DELETE_handler);
