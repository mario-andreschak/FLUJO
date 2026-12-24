import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { buildConversationList } from '@/backend/execution/flow/conversationList';
import { getConversationIndexSnapshot } from '@/backend/execution/flow/conversationIndex';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { listDeletedConversationSummaries } from '@/backend/execution/flow/conversationTrash';
import type { ConversationListQuery, ConversationStatus } from '@/shared/types/conversationSummary';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

const STATUSES = new Set<ConversationStatus>([
  'running', 'awaiting_tool_approval', 'paused_debug', 'completed', 'error', 'capped',
]);

function numberParameter(value: string | null): number | undefined {
  if (value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const params = request.nextUrl.searchParams;
  const view = params.get('view') ?? 'active';
  const states = params.getAll('state');
  const limitText = params.get('limit');
  const limit = limitText === null ? undefined : Number(limitText);
  if (
    !['active', 'archived', 'deleted', 'all'].includes(view)
    || states.some(state => !STATUSES.has(state as ConversationStatus))
    || (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0))
  ) {
    return NextResponse.json({ error: 'Invalid chat list filters.' }, { status: 400 });
  }
  const query: ConversationListQuery = {
    view: view as NonNullable<ConversationListQuery['view']>,
    ...(states.length ? { state: states as ConversationStatus[] } : {}),
    ...(params.get('agent') ? { agent: params.get('agent')! } : {}),
    ...(params.get('ai') ? { ai: params.get('ai')! } : {}),
    ...(params.get('folder') ? { folder: params.get('folder')! } : {}),
    ...(params.get('machine') ? { machine: params.get('machine')! } : {}),
    ...(numberParameter(params.get('from')) !== undefined ? { from: numberParameter(params.get('from')) } : {}),
    ...(numberParameter(params.get('to')) !== undefined ? { to: numberParameter(params.get('to')) } : {}),
    ...(params.get('q') ? { q: params.get('q')! } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(params.get('cursor') ? { cursor: params.get('cursor')! } : {}),
  };
  const [{ summaries: active, version }, marks, deleted] = await Promise.all([
    getConversationIndexSnapshot(),
    loadConversationMarks(),
    view === 'deleted' ? listDeletedConversationSummaries() : Promise.resolve([]),
  ]);
  const summaries = view === 'deleted' ? deleted : active;
  return NextResponse.json(buildConversationList(
    summaries.filter(summary => !summary.executionExtensionOwned && !summary.personaOwned),
    marks,
    query,
    version,
  ));
}

export const GET = withWorkspaceRoute(GET_handler);
