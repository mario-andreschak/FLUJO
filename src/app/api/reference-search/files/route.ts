import { NextRequest } from 'next/server';
import path from 'path';
import { fileURLToPath } from 'url';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { findReferenceFiles } from '@/backend/services/referenceSearch/findReferenceFiles';
import { createJsonEventStreamResponse } from '@/backend/utils/jsonEventStream';
import { resolveNonSecretGlobalVars } from '@/backend/utils/resolveGlobalVars';
import type { ReferenceFileMatches } from '@/shared/types/referenceSearch';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { getWorkspaceDataDir } from '@/utils/workspace';

async function rootToAbsolutePath(root: string): Promise<string | null> {
  const resolved = String(await resolveNonSecretGlobalVars(root)).trim();
  if (!resolved) return null;
  try {
    if (resolved.startsWith('file://')) return path.resolve(fileURLToPath(resolved));
    return path.isAbsolute(resolved)
      ? path.resolve(resolved)
      : path.resolve(getWorkspaceDataDir(), resolved);
  } catch {
    return null;
  }
}

/**
 * Files and folders below the given roots whose name or path matches `q`
 * (`only=folders` leaves files out).
 * Answers with one JSON line after the other (`ReferenceFileMatches`): the
 * best matches so far while the search goes on, the final ones last.
 */
async function GET_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;

  const params = new URL(request.url).searchParams;
  const query = (params.get('q') || '').trim();

  let requestedRoots: unknown = [];
  try { requestedRoots = JSON.parse(params.get('roots') || '[]'); } catch { /* invalid roots => empty */ }
  const rootCandidates = query && Array.isArray(requestedRoots)
    ? requestedRoots.filter((root): root is string => typeof root === 'string')
    : [];
  const roots = (await Promise.all(rootCandidates.map(rootToAbsolutePath)))
    .filter((root): root is string => Boolean(root));

  return createJsonEventStreamResponse<ReferenceFileMatches>(
    (report, signal) => findReferenceFiles({ roots, query, onlyFolders: params.get('only') === 'folders' }, report, signal),
    () => ({ items: [], more: false, done: true }),
    { signal: request.signal },
  );
}

export const GET = withWorkspaceRoute(GET_handler);
