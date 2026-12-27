import { NextResponse } from 'next/server';
import { bringBackFiles, countedFiles } from '@/backend/services/earlierFiles/changedFiles';
import { askEarlierFiles, cleanEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { canOpenFolder } from '@/backend/services/earlierFiles/openFolder';
import { forgetSavedFileLimits, savedFileLimits } from '@/backend/services/earlierFiles/room';
import type { EarlierFilesStatus } from '@/shared/types/earlierFiles';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { readJsonBody } from '@/utils/http/jsonBody';

export const runtime = 'nodejs';

async function status(): Promise<EarlierFilesStatus> {
  return { ...await askEarlierFiles('status', {}), canOpenFolder: canOpenFolder() };
}

/** `?saved` answers with the limits somebody set; `?apart` with the files that calls without a chat changed. */
async function GET_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const asked = new URL(request.url).searchParams;
  if (asked.has('saved')) return NextResponse.json({ limits: await savedFileLimits() });
  return NextResponse.json(asked.has('apart') ? await countedFiles({ apart: true }) : await status());
}

/** Lets FLUJO decide again how much it keeps, or brings back files that calls without a chat changed. `redo` names the change that did, and takes it back. */
async function PATCH_handler(request: Request) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const { automatic, bringBack, redo } = body.value as { automatic?: unknown; bringBack?: unknown; redo?: unknown };
  if (automatic === true) {
    await forgetSavedFileLimits();
    await cleanEarlierFiles();
    return NextResponse.json({ limits: null });
  }
  if (Array.isArray(bringBack) && bringBack.length > 0 && bringBack.every(path => typeof path === 'string')) {
    return NextResponse.json(await bringBackFiles({ apart: true }, { paths: bringBack }));
  }
  if (typeof redo === 'number') return NextResponse.json(await bringBackFiles({ calls: [redo] }, {}));
  return NextResponse.json({ error: 'automatic: true, bringBack with the paths of files, or redo with the id of a change is expected' }, { status: 400 });
}

export const GET = withWorkspaceRoute(GET_handler);
export const PATCH = withWorkspaceRoute(PATCH_handler);
