import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { resolveDirectMcpInstall } from '@/backend/services/mcp/directInstall';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { json } from '../_helpers';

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
    return json({ error: error instanceof Error ? error.message : String(error) }, 422);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
