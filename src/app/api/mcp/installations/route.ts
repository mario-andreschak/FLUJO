import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { installFromRepository } from '@/backend/services/mcp/appInstallations';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { json } from '../_helpers';
import { installationRefused } from './refused';

/** POST /api/mcp/installations: add the app a link to GitHub leads to. FLUJO downloads, installs and starts it by itself. */
async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { repositoryUrl } = (body.value ?? {}) as { repositoryUrl?: unknown };
  try {
    const app = typeof repositoryUrl === 'string' ? await installFromRepository(repositoryUrl) : null;
    if (!app) return json({ error: 'A link to a repository on GitHub is required' }, 400);
    if (!('transport' in app)) return json({ error: app.error, code: app.errorCode }, app.statusCode ?? 400);
    await recordChange(await currentSharedEditor(), {
      kind: 'mcp-server', itemId: app.name, action: 'created', before: null, after: await loadSharedItem('mcp-server', app.name),
    });
    return json({ name: app.name }, 202);
  } catch (error) {
    return installationRefused(error);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
