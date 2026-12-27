import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import {
  addUltrateamMember, addUltrateamTask, changeUltrateamTask, loadUltrateam, memberMachineChoices, messageUltrateamLead, pauseUltrateam, replaceUltrateamMember, resumeUltrateam,
  retireUltrateamMember, setUltrateamMember, stopUltrateam, stopUltrateamMember, viewUltrateam,
} from '@/backend/services/ultrateam';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { createLogger } from '@/utils/logger';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { readJsonBody } from '@/utils/http/jsonBody';
import { answerUltrateamError } from '../_answer';
import { refusal } from '@/shared/refusal';

export const runtime = 'nodejs';

const log = createLogger('app/api/ultrateam/[teamId]');

type Params = { params: Promise<{ teamId: string }> };
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const ACTIONS = 'pause, resume, stop, stop-member {member}, message {text, taskId?}, add-task {name, text, operationId?}, change-task {taskId, text?, acceptance?, name?, takenBack?}, add-member {member}, set-member {name, model?, effort?, machineId?, instructions?}, replace-member {name, model?, effort?, machineId?} or retire-member {name}';

async function admit(request: Request, { params }: Params): Promise<{ teamId: string } | NextResponse> {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { teamId } = await params;
  if (!TEAM_ID.test(teamId ?? '')) return NextResponse.json({ error: 'Invalid teamId' }, { status: 400 });
  return { teamId };
}

/**
 * One team as its card shows it (#1706), with `machines`: the machines a member can be placed on besides this one, as
 * this machine names them (#1894; a linked machine asking sees only itself), or `machinesProblem`, the reason they cannot be read.
 * `?changesOf=<taskId>` adds to that task everything that was changed about it (#1918), and what was handed in for it;
 * with `&file=<path>` only this file of it, whole.
 */
async function GET_handler(request: Request, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const record = await loadUltrateam(admitted.teamId);
  if (!record) return NextResponse.json(refusal('team-gone', 'There is no such team.'), { status: 404 });
  const machines = await memberMachineChoices().then((list) => ({ machines: list }), (error: unknown) => {
    log.warn('Could not read the machines a team member can be placed on', { teamId: admitted.teamId, error });
    return { machinesProblem: error instanceof Error ? error.message : String(error) };
  });
  const { searchParams } = new URL(request.url);
  const team = await viewUltrateam(record, searchParams.get('changesOf') ?? undefined, searchParams.get('file') ?? undefined);
  return NextResponse.json({ team, ...machines }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * The team view's buttons and the team API (#1706, #1870, #1880, #1889). Send JSON with `action`: ACTIONS above.
 * Every change answers with the team as it is now; `change-task` also with `task`, the id of the task that was changed,
 * or of the new one made from a task that was done.
 */
async function PATCH_handler(request: Request, context: Params) {
  const admitted = await admit(request, context);
  if (admitted instanceof NextResponse) return admitted;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const input = (body.value && typeof body.value === 'object' ? body.value : {}) as Record<string, unknown>;
  const { teamId } = admitted;
  const record = await loadUltrateam(teamId);
  if (!record) return NextResponse.json(refusal('team-gone', 'There is no such team.'), { status: 404 });
  let changed: UltrateamRecord | null | undefined;
  let task: string | undefined;
  try {
    switch (input.action) {
      case 'pause': changed = await pauseUltrateam(teamId, 'person'); break;
      case 'resume': changed = await resumeUltrateam(teamId); break;
      case 'stop': changed = await stopUltrateam(teamId); break;
      case 'stop-member': {
        const member = typeof input.member === 'string' ? input.member : '';
        if (!record.members.some((candidate) => candidate.name === member)) return NextResponse.json({ error: 'The team has no such member.' }, { status: 404 });
        changed = await stopUltrateamMember(teamId, member);
        break;
      }
      case 'message': await messageUltrateamLead(teamId, input.text, input.taskId); break;
      case 'add-task': await addUltrateamTask(teamId, input); break;
      case 'change-task': task = (await changeUltrateamTask(teamId, input, 'person')).taskId; break;
      case 'add-member': changed = await addUltrateamMember(teamId, input.member && typeof input.member === 'object' ? { role: 'builder', ...input.member } : input.member); break;
      case 'set-member': changed = await setUltrateamMember(teamId, input); break;
      case 'replace-member': changed = await replaceUltrateamMember(teamId, input); break;
      case 'retire-member': changed = await retireUltrateamMember(teamId, input.name); break;
      default: return NextResponse.json({ error: `Send JSON with "action": ${ACTIONS}.` }, { status: 400 });
    }
  } catch (error) {
    return answerUltrateamError(error, 'Changing the team');
  }
  return NextResponse.json({ team: await viewUltrateam(changed ?? await loadUltrateam(teamId) ?? record), ...(task ? { task } : {}) });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
