import partition from 'lodash/partition';
import type { NextRequest } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { deletionSoon, runningDeletions, startDeletion } from '@/backend/services/trash/deletions';
import { FILE_RECORD_ID_RULE } from '@/shared/recordId';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { handsOf, isThingToDelete } from './addresses';

/** GET /api/deletions: what this person deletes or brings back right now, for a page that was opened anew meanwhile. */
async function GET_handler(request?: Request) {
  const locked = await assertUnlocked();
  return locked ?? Response.json(await runningDeletions(request ? handsOf(request) : undefined));
}

/**
 * POST /api/deletions: moves agents, automations, apps and AI models to the trash, all of them in one step for the page:
 * `{ id, things: [{ kind, id, name }] }`. The work goes on to its end without the page. The answer comes at the end or
 * after a moment, with how far it is: the same request again waits for the rest. `kept` says what is still there, and why.
 */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { id, things } = (json.value ?? {}) as { id?: unknown; things?: unknown };
  if (typeof id !== 'string' || !FILE_RECORD_ID_RULE.pattern.test(id) || !Array.isArray(things)) {
    return Response.json({ error: 'Say what to delete, and give this deletion an id.' }, { status: 400 });
  }
  const [known, unknown] = partition(things, isThingToDelete);
  await startDeletion(id, known, handsOf(request));
  const deletion = await deletionSoon(id);
  return Response.json({
    ...deletion,
    kept: [...deletion.kept, ...unknown.map((thing) => ({ id: String((thing as { id?: unknown } | null)?.id), reason: { error: 'FLUJO does not know what this is.' } }))],
  });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
