import { NextResponse } from 'next/server';
import { agentCapacityView, loadAgentCapacitySettings, updateAgentCapacitySettings } from '@/backend/services/agentCapacity';
import { recheckBackgroundPlaces } from '@/backend/execution/flow/backgroundPlaces';
import { validateAgentCapacityPatch } from '@/shared/agentCapacity';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { createLogger } from '@/utils/logger';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';
import { refusalOf } from '@/shared/refusal';

export const runtime = 'nodejs';

const log = createLogger('app/api/agent-capacity/route');

/** How many runs, live chat views and helpers FLUJO handles at once (#1706). */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  return NextResponse.json(agentCapacityView(await loadAgentCapacitySettings()));
}

/** Set some numbers; `null` goes back to the automatic number. */
async function PATCH_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const validation = validateAgentCapacityPatch(jsonBody.value);
  if (!validation.ok) {
    return NextResponse.json({ ...refusalOf(validation), field: validation.field }, { status: 400 });
  }
  try {
    const saved = await updateAgentCapacitySettings(validation.patch);
    // More places may let waiting helpers start right away.
    recheckBackgroundPlaces();
    return NextResponse.json(agentCapacityView(saved));
  } catch (error) {
    log.error('Could not save the capacity settings', error);
    return NextResponse.json({ error: 'save-failed' }, { status: 500 });
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
