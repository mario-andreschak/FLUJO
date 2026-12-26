import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { resolveDirectMcpInstall } from '@/backend/services/mcp/directInstall';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { createLogger } from '@/utils/logger';
import { PastedSourceError } from '@/utils/mcp/pastedSource';
import { json } from '../_helpers';
import { refusal, refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/mcp/resolve/route');

/**
 * POST /api/mcp/resolve `{ source }`: which app a pasted address, GitHub link,
 * command or config stands for. Nothing is installed, started or saved.
 */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { source } = body.value as { source?: unknown };
  if (!source) return json({ error: 'Say what to add: an address, a GitHub link, a command or a config.' }, 400);
  try {
    const { config, github, missingInputs } = await resolveDirectMcpInstall({ source });
    return json({ config, github, missingInputs });
  } catch (error) {
    if (error instanceof PastedSourceError) return json(refusalOf(error), 422);
    log.warn('Could not read what was pasted to add an app', error);
    return json(refusal('app-source-unreadable', 'FLUJO could not read this. Check it and your internet connection, then try again.'), 422);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
