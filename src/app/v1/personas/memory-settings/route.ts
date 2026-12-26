import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withWorkspaceRoute } from '@/app/api/_workspace';
import { getMemorySettings, setMemorySettings } from '@/backend/services/enduringAgents/memorySettings';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { brokeOff } from '@/app/api/_brokeOff';

const log = createLogger('app/v1/personas/memory-settings/route');
export const dynamic = 'force-dynamic';

const MemorySettingsPatchSchema = z.object({ autoPromoteEnabled: z.boolean() }).strict();

async function readSettings() {
  const { autoPromoteEnabled } = await getMemorySettings();
  return NextResponse.json({ autoPromoteEnabled });
}

async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  return readSettings();
}

/** Whether agents with memory keep by themselves what came up in several conversations; for the whole workspace. */
async function PATCH_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request); if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true }); if (locked) return locked;
  const patch = MemorySettingsPatchSchema.safeParse(await readJsonBodyOr(request, null));
  if (!patch.success) return NextResponse.json({ error: 'Invalid memory settings.' }, { status: 400 });
  try {
    await setMemorySettings(patch.data);
    return await readSettings();
  } catch (error) {
    log.error('Failed to save memory settings', error);
    return brokeOff(error, 'Failed to save memory settings.');
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
