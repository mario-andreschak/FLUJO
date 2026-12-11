import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deleteWorkflowCommand, listWorkflowCommands } from '@/backend/services/ultracode/workflowCommands';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

/** Workflows saved as chat commands in this workspace (#1706), for the Commands list. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const commands = await listWorkflowCommands();
  return NextResponse.json({
    commands: commands.map((command) => ({ name: command.name, description: command.description, phases: command.meta.phases ?? [], updatedAt: command.updatedAt })),
  });
}

/** `?name=review` removes that saved command. */
async function DELETE_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const removed = await deleteWorkflowCommand(new URL(request.url).searchParams.get('name'));
  return removed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Give a valid command name.' }, { status: 400 });
}

export const GET = withWorkspaceRoute(GET_handler);
export const DELETE = withWorkspaceRoute(DELETE_handler);
