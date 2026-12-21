import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listTeamModelChoices } from '@/backend/services/ultrateam';
import { fleetJson } from '@/backend/services/fleet/client';
import { fleetStatus, problemFrom } from '@/backend/services/fleet/errors';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * The AIs a team member can use, each with the reasoning efforts it offers (#1889): this machine's, or with
 * `?machineId=` a linked machine's (asked through the fleet link).
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const machineId = new URL(request.url).searchParams.get('machineId');
  if (!machineId) return NextResponse.json({ models: await listTeamModelChoices() }, { headers: { 'Cache-Control': 'no-store' } });
  if (!MACHINE_ID.test(machineId)) return NextResponse.json({ error: 'Invalid machineId' }, { status: 400 });
  try {
    const answer = await fleetJson<{ models?: UltrateamModelChoice[] }>(machineId, '/api/ultrateam/models', { timeoutMs: 30_000 });
    return NextResponse.json({ models: answer.models ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const problem = problemFrom(error, 'PEER_UNREACHABLE');
    return NextResponse.json({ error: problem.message, problem }, { status: fleetStatus(error) === 500 ? 502 : fleetStatus(error) });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
