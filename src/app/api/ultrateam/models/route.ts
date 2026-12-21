import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listTeamModelChoices } from '@/backend/services/ultrateam';
import { fleetJson } from '@/backend/services/fleet/client';
import { FleetError, fleetStatus, problemFrom } from '@/backend/services/fleet/errors';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { thisMachineId } from '@/backend/services/fleet/identity';
import type { UltrateamModelChoice } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * The AIs a team member can use, each with the reasoning efforts it offers (#1889): this machine's, or with
 * `?machineId=` a linked machine's (asked through the fleet link). A linked machine asking here gets only this
 * machine's: it cannot read a third machine through this one's links.
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const machineId = new URL(request.url).searchParams.get('machineId');
  if (machineId && !MACHINE_ID.test(machineId)) return NextResponse.json({ error: 'Invalid machineId' }, { status: 400 });
  if (!machineId || machineId === await thisMachineId().catch(() => null)) {
    return NextResponse.json({ models: await listTeamModelChoices() }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (linkedMachineCaller()) {
    const problem = problemFrom(FleetError.of('SCOPE_DENIED', 'A linked machine can only read the AIs of the machine it calls.', { detail: machineId }));
    return NextResponse.json({ error: problem.message, problem }, { status: 403 });
  }
  try {
    const answer = await fleetJson<{ models?: UltrateamModelChoice[] }>(machineId, '/api/ultrateam/models', { timeoutMs: 30_000 });
    return NextResponse.json({ models: answer.models ?? [] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const problem = problemFrom(error, 'PEER_UNREACHABLE');
    return NextResponse.json({ error: problem.message, problem }, { status: fleetStatus(error) === 500 ? 502 : fleetStatus(error) });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
