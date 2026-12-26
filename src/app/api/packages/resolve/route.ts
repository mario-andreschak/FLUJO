import { withWorkspaceRoute } from '@/app/api/_workspace';
/**
 * POST /api/packages/resolve (issue #194).
 *
 * Backend for the second page of "Share as a package": given the user's raw
 * selection, walk it to its full dependency closure (helpers, AI models, apps,
 * what an automation needs). Returns ids and notes only, for example on an app
 * that exists only here and stays; no entity payloads and no secret material.
 *
 * Guarded fail-closed with `assertUnlocked` then `assertLocalRequest`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import {
  previewPackageSecrets,
  previewPackageGlobals,
  resolvePackageSelection,
  type PackageSelection,
} from '@/backend/services/packages/buildPackage';
import { createLogger } from '@/utils/logger';
import { readJsonBody } from '@/utils/http/jsonBody';

const log = createLogger('app/api/packages/resolve/route');

function sanitizeStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

async function POST_handler(request: NextRequest) {
  const lock = await assertUnlocked();
  if (lock) return lock;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const body: unknown = jsonBody.value;

  const raw = (body ?? {}) as Record<string, unknown>;
  const selection: PackageSelection = {
    flowIds: sanitizeStringArray(raw.flowIds),
    modelIds: sanitizeStringArray(raw.modelIds),
    mcpServerNames: sanitizeStringArray(raw.mcpServerNames),
    plannedExecutionIds: sanitizeStringArray(raw.plannedExecutionIds),
  };

  try {
    const { resolved, entities } = await resolvePackageSelection(selection);
    const secrets = previewPackageSecrets(resolved, entities);
    const globals = previewPackageGlobals(resolved, entities);
    return NextResponse.json({
      resolved,
      secrets,
      globals,
    });
  } catch (err) {
    log.error('Failed to resolve package selection', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to resolve selection' },
      { status: 500 },
    );
  }
}

export const POST = withWorkspaceRoute(POST_handler);
