import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { DELETE as deleteConversations } from '@/app/v1/chat/conversations/route';
import {
  buildConversationList,
  expandConversationIdsWithHelpers,
} from '@/backend/execution/flow/conversationList';
import { getConversationIndexSnapshot } from '@/backend/execution/flow/conversationIndex';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import type { ConversationListQuery } from '@/shared/types/conversationSummary';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';

async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const body = json.value as { ids?: unknown; filter?: ConversationListQuery };
  let ids: string[];
  if (Array.isArray(body.ids) && body.ids.every(id => typeof id === 'string')) {
    ids = body.ids;
  } else if (body.filter && typeof body.filter === 'object') {
    const [{ summaries }, marks] = await Promise.all([
      getConversationIndexSnapshot(),
      loadConversationMarks(),
    ]);
    const filter = { ...body.filter };
    delete filter.cursor;
    delete filter.limit;
    const page = buildConversationList(summaries, marks, filter);
    const roots = [
      ...page.groups.needsYou,
      ...page.groups.working,
      ...page.rows,
    ].map(row => row.id);
    ids = expandConversationIdsWithHelpers(roots, summaries);
  } else {
    return NextResponse.json({ error: 'Choose chats or a list filter to delete.' }, { status: 400 });
  }
  if (ids.length === 0) return NextResponse.json({ deleted: 0, errors: 0 });
  const delegated = new NextRequest(request.url, {
    method: 'DELETE',
    headers: request.headers,
    body: JSON.stringify({ ids }),
  });
  return deleteConversations(delegated);
}

export const POST = withWorkspaceRoute(POST_handler);
