/**
 * POST /api/mcp/bundles — review or install an MCP bundle (.mcpb) file (#1230).
 *
 * The file comes first, in parts, with PUT /api/uploads/{uploadId}. Body:
 *   - `uploadId`: the id it was sent under
 *   - `action`: `review` (describe it, write nothing) or `install`
 *   - for `install`: `reviewedDigest` (from the review), `serverName` and
 *     `userConfig` (an object with the bundle's settings)
 *
 * Review answers a `McpbReview`; install answers a `McpbInstallResult` (202)
 * and goes on by itself, like every other installation of an app. Failures
 * answer `{ error, code, fields? }` with words meant for the person. The route
 * is local-only and a `host` route: an installed bundle runs as a program on
 * this computer.
 */
import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { installFromBundle } from '@/backend/services/mcp/appInstallations';
import { reviewMcpbBundle } from '@/backend/services/mcp/mcpb/install';
import { McpbError } from '@/backend/services/mcp/mcpb/manifest';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { isUploadId, uploadedFile } from '@/backend/services/uploads';
import type { McpbErrorBody, McpbInstallResult } from '@/shared/types/mcp/mcpb';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { json } from '../_helpers';
import { refusal } from '@/shared/refusal';

const log = createLogger('app/api/mcp/bundles/route');

const failure = (body: McpbErrorBody, status: number): Response => json(body, status);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

async function POST_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const lock = await assertUnlocked();
  if (lock) return lock;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { uploadId, action, reviewedDigest, serverName, userConfig = {} } = isRecord(body.value) ? body.value : {};
  const file = isUploadId(uploadId) ? await uploadedFile(uploadId) : undefined;
  if (!file || !isUploadId(uploadId)) return failure({ error: 'Send the .mcpb file again.', code: 'not-a-bundle' }, 404);

  try {
    if (action === 'review') return json(await reviewMcpbBundle(file.path), 200);
    if (action !== 'install') return failure({ error: 'Unknown action: use "review" or "install".' }, 400);
    if (typeof reviewedDigest !== 'string' || typeof serverName !== 'string') {
      return failure({ error: 'Review the bundle before installing it.', code: 'changed-since-review' }, 400);
    }
    if (!isRecord(userConfig)) return failure({ error: 'The settings could not be read. Try again.', code: 'invalid-config' }, 400);
    const added = await installFromBundle(uploadId, { reviewedDigest, serverName, userConfig });
    if (added.isNew) {
      await recordChange(await currentSharedEditor(), {
        kind: 'mcp-server', itemId: added.serverName, action: 'created', before: null, after: await loadSharedItem('mcp-server', added.serverName),
      });
    }
    return json({ serverName: added.serverName } satisfies McpbInstallResult, 202);
  } catch (error) {
    if (error instanceof McpbError) {
      return failure({
        ...refusal(error.code, error.message),
        ...(error.code === 'invalid-manifest' && { detail: error.message }),
        ...(error.fields ? { fields: error.fields } : {}),
      }, error.status);
    }
    if (error instanceof HostAccessRequiredError) {
      return failure({ error: error.message, code: 'host-install-blocked' }, error.status);
    }
    log.error('Installing an MCP bundle failed', error);
    return failure({ error: 'Installing the bundle failed. The FLUJO log has the details.' }, 500);
  }
}

export const POST = withWorkspaceRoute(POST_handler);
