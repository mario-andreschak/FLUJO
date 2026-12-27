import { withWorkspaceRoute } from '@/app/api/_workspace';
import { workspaceAdminStepRefused } from '@/backend/services/accounts/workspaceAdminStep';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import {
  changeGlobalValues, readGlobalValue, readGlobalValues, type ValueChanges,
} from '@/backend/services/globalValues';
import type { ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';
import { refusal } from '@/shared/refusal';
import { isRecord } from '@/shared/utils/records';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { createLogger } from '@/utils/logger';
import { NextRequest, NextResponse } from 'next/server';

const log = createLogger('app/api/env/route');

function failed(error: unknown) {
  log.error('Environment variables API error:', error);
  return NextResponse.json({
    error: `Internal server error: ${error instanceof Error ? error.message : 'Unknown error'}`,
  }, { status: 500 });
}

async function GET_handler(req: NextRequest) {
  // Local-only: `?includeSecrets=true` decrypts and returns plaintext API keys,
  // so a cross-origin browser must never reach the decrypt path (#141). Reject
  // before any crypto/lock work.
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  const { searchParams } = new URL(req.url);
  const includeSecrets = searchParams.get('includeSecrets') === 'true';
  // Multi-user mode (#575): plain-text secrets are a workspace `admin` step.
  // Team members use the keys in runs but see them masked. No-op while off.
  if (includeSecrets) {
    const refused = await workspaceAdminStepRefused();
    if (refused) return refused;
  }

  try {
    const key = searchParams.get('key');
    return NextResponse.json(key
      ? await readGlobalValue(key, includeSecrets) ?? {}
      : { variables: await readGlobalValues(includeSecrets) });
  } catch (error) {
    return failed(error);
  }
}

/** What the request asks for, or why it cannot be done. */
function changesIn(body: Record<string, unknown>): ValueChanges | string {
  const { action, key, value, metadata, variables, renames, remove, seen } = body;
  if (action === 'setAll') {
    if (!isRecord(variables)) return 'Variables object is required';
    return {
      set: variables,
      remove: Array.isArray(remove) ? remove.filter(name => typeof name === 'string') : [],
      renames: isRecord(renames) ? renames as Record<string, string> : {},
      seen: isRecord(seen) ? seen : {},
    };
  }
  if (action !== 'set' && action !== 'delete') return 'Invalid action';
  if (typeof key !== 'string' || !key) return 'Key is required';
  return action === 'set' ? { set: { [key]: { value, metadata } } } : { remove: [key] };
}

async function POST_handler(req: NextRequest) {
  // Local-only: this route persists (and encrypts) env vars, so reject
  // cross-origin / DNS-rebinding callers first (#141).
  const notLocal = assertLocalRequest(req);
  if (notLocal) return notLocal;

  const _lock = await assertUnlocked();
  if (_lock) return _lock;

  try {
    const jsonBody = await readJsonBody(req);
    if (!jsonBody.ok) return jsonBody.response;
    const changes = changesIn(jsonBody.value);
    if (typeof changes === 'string') return NextResponse.json({ error: changes }, { status: 400 });

    const outcome = await changeGlobalValues(changes);
    if (outcome.status === 'changed-meanwhile') {
      return NextResponse.json({
        code: 'VALUES_CHANGED_MEANWHILE',
        error: 'Some of these values were changed in the meantime, so nothing is saved yet.',
        current: outcome.current,
      } satisfies ValuesChangedMeanwhile, { status: 409 });
    }
    if (outcome.status === 'apps-start-with-it') {
      const { apps } = outcome;
      return NextResponse.json(refusal(
        'start-value',
        `These apps start with a value you wanted to change: ${apps.join(', ')}. Only someone who may use the computer FLUJO runs on may change it.`,
        { names: apps },
      ), { status: new HostAccessRequiredError('local-mcp-server-launch').status });
    }
    if (outcome.status === 'nothing-to-rename') {
      return NextResponse.json(refusal(
        'value-gone',
        `"${outcome.from}" is no longer stored, so "${outcome.to}" has no value to keep. Type the value again.`,
        { old: outcome.from, name: outcome.to },
      ), { status: 409 });
    }
    return NextResponse.json({ success: true, variables: outcome.values });
  } catch (error) {
    return failed(error);
  }
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
