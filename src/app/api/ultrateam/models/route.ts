import path from 'node:path';
import { NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { listTeamModelChoices } from '@/backend/services/ultrateam';
import { fleetJson } from '@/backend/services/fleet/client';
import { FleetError, fleetStatus, problemFrom } from '@/backend/services/fleet/errors';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import { thisMachineId } from '@/backend/services/fleet/identity';
import { loadProjectState } from '@/backend/services/projects/projectStore';
import type { UltrateamChoices } from '@/shared/types/ultrateam';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const runtime = 'nodejs';

const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * The AIs a team member can use, each with the reasoning efforts it offers (#1889), and the folders a team can work in: this machine's, or with
 * `?machineId=` a linked machine's (asked through the fleet link). `&through=` asks it through another linked machine,
 * the one that hosts the team and reaches `machineId` with its own link (#1894). A linked machine asking here gets only
 * this machine's: it cannot read a third machine through this one's links.
 */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const search = new URL(request.url).searchParams;
  const machineId = search.get('machineId');
  const through = search.get('through');
  if (machineId && !MACHINE_ID.test(machineId)) return NextResponse.json({ error: 'Invalid machineId' }, { status: 400 });
  if (through && (!MACHINE_ID.test(through) || !machineId)) return NextResponse.json({ error: 'Invalid through: name the machineId to read through it' }, { status: 400 });
  const here = await thisMachineId().catch(() => null);
  if (!machineId || machineId === here) {
    const [models, { projects }] = await Promise.all([listTeamModelChoices(), loadProjectState()]);
    const folders = projects.map(folder => ({ path: folder, name: path.basename(folder) || folder }));
    return NextResponse.json({ models, folders } satisfies UltrateamChoices, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (linkedMachineCaller()) {
    const problem = problemFrom(FleetError.of('SCOPE_DENIED', 'A connected machine can only read the AIs of the machine it calls.', { detail: machineId }));
    return NextResponse.json({ error: problem.message, problem }, { status: 403 });
  }
  const viaOther = through && through !== here && through !== machineId;
  try {
    const answer = viaOther
      ? await fleetJson<Partial<UltrateamChoices>>(through, `/api/ultrateam/models?machineId=${encodeURIComponent(machineId)}`, { timeoutMs: 60_000 })
      : await fleetJson<Partial<UltrateamChoices>>(machineId, '/api/ultrateam/models', { timeoutMs: 30_000 });
    return NextResponse.json({ models: answer.models ?? [], folders: answer.folders } satisfies UltrateamChoices, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const problem = problemFrom(error, 'PEER_UNREACHABLE');
    return NextResponse.json({ error: problem.message, problem }, { status: fleetStatus(error) === 500 ? 502 : fleetStatus(error) });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
