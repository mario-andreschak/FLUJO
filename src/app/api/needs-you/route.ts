import { withWorkspaceRoute } from '@/app/api/_workspace';
import type { PendingInput, PendingInputOwner } from '@/backend/execution/flow/pendingInputState';
import type { SharedState } from '@/backend/execution/flow/types';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { listCollectionItems } from '@/utils/storage/backend';

const log = createLogger('app/api/needs-you/route');

type MatterSource = 'chat' | 'automation' | 'persona' | 'meeting' | 'machine';

interface OpenMatter {
  id: string;
  kind: 'question' | 'form' | 'approval' | 'decision' | 'task' | 'ticket';
  source: MatterSource;
  chat: string;
  helper?: string;
  title: string;
  text: string;
  why?: string;
  options?: unknown;
  schema?: unknown;
  actions: string[];
  askedAt: number;
}

function sourceOf(owner: PendingInputOwner): MatterSource {
  if (owner.kind === 'automation') return 'automation';
  if (owner.kind === 'persona') return 'persona';
  if (owner.kind === 'meeting') return 'meeting';
  return 'chat';
}

function rootChatOf(state: SharedState, input?: PendingInput): string {
  if (input?.askedBy.kind === 'helper') {
    return state.parentConversationId ?? state.parentRunId ?? state.conversationId ?? input.askedBy.conversationId;
  }
  return state.conversationId ?? '';
}

function matterOf(state: SharedState, input: PendingInput): OpenMatter {
  const common = {
    id: input.id,
    source: sourceOf(input.askedBy),
    chat: rootChatOf(state, input),
    ...(input.askedBy.kind === 'helper' ? { helper: input.askedBy.conversationId } : {}),
    title: state.title || input.text,
    text: input.text,
    askedAt: input.askedAt,
  };
  if (input.kind === 'question') {
    return { ...common, kind: 'question', options: input.questions, actions: ['answer', 'decline'] };
  }
  if (input.kind === 'form') {
    return {
      ...common,
      kind: 'form',
      ...(input.mode === 'form' ? { schema: input.requestedSchema ?? {} } : { options: { url: input.url } }),
      actions: input.mode === 'form' ? ['submit', 'decline', 'cancel'] : ['done', 'decline', 'cancel'],
    };
  }
  return {
    ...common,
    kind: 'approval',
    why: input.toolCall.function.name,
    options: { tool: input.toolCall.function.name, arguments: input.toolCall.function.arguments },
    actions: ['approve', 'reject'],
  };
}

function sourceOfState(state: SharedState): MatterSource {
  if (state.meetingParticipant) return 'meeting';
  if (state.personaAttribution) return 'persona';
  return state.unattended ? 'automation' : 'chat';
}

function humanTaskMatter(state: SharedState): OpenMatter | undefined {
  const task = state.humanTask;
  if (!task || task.decision || !['waiting', 'awaiting_tool_approval', 'running'].includes(state.status ?? '')) return undefined;
  return {
    id: task.requestId,
    kind: 'task',
    source: sourceOfState(state),
    chat: state.parentConversationId ?? state.parentRunId ?? state.conversationId ?? '',
    ...(state.parentConversationId || state.parentRunId ? { helper: state.conversationId } : {}),
    title: task.title,
    text: task.prompt,
    ...(task.fields ? { schema: task.fields } : {}),
    actions: task.mode === 'approval' ? ['approve', 'reject'] : ['submit', 'decline'],
    askedAt: Date.parse(task.createdAt),
  };
}

async function GET_handler(request: Request): Promise<Response> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request, { strictLoopback: true });
  if (notLocal) return notLocal;

  try {
    const states = await listCollectionItems<SharedState>('conversations');
    const matters = states.flatMap((state) => [
      ...(state.pendingInputs ?? []).map(input => matterOf(state, input)),
      ...(humanTaskMatter(state) ? [humanTaskMatter(state)!] : []),
    ]).sort((a, b) => a.askedAt - b.askedAt || a.id.localeCompare(b.id));
    return Response.json({ matters });
  } catch (error) {
    log.error('Could not list open matters', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
