import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import {
  continueWorkflowRun,
  getWorkflowRun,
  pauseWorkflowRun,
  restartWorkflowHelper,
  stopWorkflowHelper,
  stopWorkflowRun,
} from '@/backend/execution/flow/ultracode/workflowEngine';
import { loadWorkflowRun } from '@/backend/execution/flow/ultracode/workflowRunLog';
import { saveWorkflowCommand } from '@/backend/services/ultracode/workflowCommands';
import { saveWorkflowAsAgent } from '@/backend/services/ultracode/workflowAgent';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

type Params = { params: Promise<{ conversationId: string; runId: string }> };
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function admit(request: NextRequest, { params }: Params): Promise<{ conversationId: string; runId: string } | NextResponse> {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { conversationId, runId } = await params;
  if (!conversationId || !SAFE_ID.test(conversationId) || !runId || !SAFE_ID.test(runId)) {
    return NextResponse.json({ error: 'Invalid conversationId or runId' }, { status: 400 });
  }
  return { conversationId, runId };
}

/** One run; `?script=1` adds the script, for "Show script". */
async function GET_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const run = await getWorkflowRun(admitted.runId);
  if (!run || run.conversationId !== admitted.conversationId) return NextResponse.json({ error: 'Workflow not found.' }, { status: 404 });
  const withScript = new URL(request.url).searchParams.get('script') === '1';
  const script = withScript ? (await loadWorkflowRun(admitted.runId))?.script : undefined;
  return NextResponse.json({ run, ...(script ? { script } : {}) });
}

/**
 * The live card's buttons (#1706): `{ "action": "pause" | "continue" | "stop" }` for the run,
 * `{ "action": "stop-helper" | "restart-helper", "position": n }` for one helper, and
 * `{ "action": "save-command", "name": "review" }` or `{ "action": "save-agent", "name": "…" }`.
 */
async function POST_handler(request: NextRequest, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body = (jsonBody.value ?? {}) as { action?: unknown; position?: unknown; name?: unknown };
  const { conversationId, runId } = admitted;
  const position = typeof body.position === 'number' && Number.isSafeInteger(body.position) ? body.position : -1;
  switch (body.action) {
    case 'pause':
    case 'continue':
    case 'stop': {
      const outcome = body.action === 'pause' ? await pauseWorkflowRun(runId, conversationId)
        : body.action === 'continue' ? await continueWorkflowRun(runId, { conversationId })
          : await stopWorkflowRun(runId, conversationId);
      return outcome.ok ? NextResponse.json({ run: outcome.run }) : NextResponse.json(refusalOf(outcome), { status: 409 });
    }
    case 'stop-helper':
    case 'restart-helper': {
      const done = body.action === 'stop-helper' ? stopWorkflowHelper(runId, position, conversationId) : restartWorkflowHelper(runId, position, conversationId);
      return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'That helper is not running.' }, { status: 409 });
    }
    case 'save-command':
    case 'save-agent': {
      const record = await loadWorkflowRun(runId);
      if (!record || record.conversationId !== conversationId) return NextResponse.json({ error: 'Workflow not found.' }, { status: 404 });
      if (body.action === 'save-command') {
        const saved = await saveWorkflowCommand({ name: body.name, script: record.script });
        return saved.ok ? NextResponse.json({ command: { name: saved.command.name, description: saved.command.description } }, { status: 201 })
          : NextResponse.json({ ...refusalOf(saved), field: saved.field }, { status: 400 });
      }
      const agent = await saveWorkflowAsAgent(record, typeof body.name === 'string' ? body.name : undefined);
      return agent.ok ? NextResponse.json(agent, { status: 201 }) : NextResponse.json(refusalOf(agent), { status: 409 });
    }
    default:
      return NextResponse.json({ error: 'Use action pause, continue, stop, stop-helper, restart-helper, save-command or save-agent.' }, { status: 400 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
